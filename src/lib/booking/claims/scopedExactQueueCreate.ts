import 'server-only';
import type {ConnectionPool,Transaction} from 'mssql';
import {getPool,sql} from '@/lib/db';
import {cutScopedClaimsRequested} from './cutScopedClaimsPolicy';
import {assertScopedQueueCreateInTx,assertPersistedScopedQueueInTx} from './cutScopedQueueOccupancy';
import {resolveCatalogSnapshotKind} from '@/lib/catalog/catalogItemKind';
import {isBusinessDateString} from '@/lib/booking/domain/BusinessDate';
import {getCairoBusinessDate} from '@/lib/businessDate';
import {getEmployeeEffectiveSchedule,getEmployeeBusyIntervals} from '@/lib/scheduleIntegrity';
import {findEarliestAvailableInterval} from '@/lib/scheduleIntervals';
import {hashServiceSet} from '@/lib/booking/publicBookingCreateLocks';
import {normalizePublicBookingPhone,isUsableCustomerPhone} from '@/lib/publicBookingHelpers';
import {normalizeQueueHistoryActorColumn} from '@/lib/queue/queueTicketHistoryActor';
import {getChairNumber} from '@/lib/chairMapping';
import type {QueuePortHooks} from '@/apps/queue/internal/queuePortAdapter';
import type {CreateQueueResponse} from '@/lib/operationsQueueTypes';
import {bridgeQueueCommitOccupancy,bridgeQueuePublishCreatedEvent} from '@/lib/queue/queuePortLegacyBridge';

const deny=()=>Error('SCOPED_EXACT_QUEUE_UNPROVEN');
type LineInput={proId:number;qty:number};
type Line=LineInput&{proName:string;durationMinutes:number;price:number};
export type ScopedExactQueueInput={branchId:number;empId:number|null;services:readonly LineInput[];customer?:{clientId?:number|null;name?:string;phone?:string};notes?:string|null;
  expectedStartAt?:string;expectedEndAt?:string;advisoryExpectedStartAt?:string;style:'legacy'|'operations';hooks:QueuePortHooks;source:'walk_in'|'operations_barber_header'};
type Result=Omit<CreateQueueResponse,'services'>&{services:Line[];createdTime:string;notes:string|null};
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0&&x<2147483647;
function normalizeLines(raw:readonly LineInput[]){
 if(!Array.isArray(raw)||!raw.length||raw.length>40)throw deny();
 const quantities=new Map<number,number>();
 for(const l of raw){
  if(!l||!positive(l.proId)||!positive(l.qty)||l.qty>20)throw deny();
  const q=(quantities.get(l.proId)??0)+l.qty;if(q>20)throw deny();quantities.set(l.proId,q);
 }
 if([...quantities.values()].reduce((s,q)=>s+q,0)>40)throw deny();
 return [...quantities].map(([proId,qty])=>({proId,qty}));
}
async function exactPlan(db:ConnectionPool|Transaction,tenantId:string,empId:number|null,lines:readonly LineInput[]):Promise<{services:Line[];duration:number}>{
 if(empId!==null){
  const owned=await db.request().input('emp',sql.Int,empId).input('tenant',sql.UniqueIdentifier,tenantId).query<{EmpID:number}>(`SELECT EmpID FROM dbo.TblEmp WITH(HOLDLOCK) WHERE EmpID=@emp AND TenantId=@tenant AND isActive=1`);
  if(owned.recordset.length!==1||owned.recordset[0].EmpID!==empId)throw deny();
 }
 const services:Line[]=[];
 for(const l of lines){
  const r=await db.request().input('id',sql.Int,l.proId).input('tenant',sql.UniqueIdentifier,tenantId).query<{
    ProID:number;ProName:string;DurationMinutes:number|null;SPrice1:number|null;ProType:string|null;CatID:number|null;CatType:string|null;CategoryId:number|null;
  }>(`SELECT p.ProID,p.ProName,p.DurationMinutes,p.SPrice1,p.ProType,p.CatID,c.CatType,c.CatID CategoryId
   FROM dbo.TblPro p WITH(HOLDLOCK) LEFT JOIN dbo.TblCat c WITH(HOLDLOCK) ON c.CatID=p.CatID AND c.TenantId=@tenant
   WHERE p.ProID=@id AND p.TenantId=@tenant AND (p.isDeleted=0 OR p.isDeleted IS NULL)`);
  const x=r.recordset[0];
  if(r.recordset.length!==1||!x||x.ProID!==l.proId||(x.CatID!==null&&x.CategoryId!==x.CatID)||resolveCatalogSnapshotKind(x.ProType,x.CatType)!=='serv'||typeof x.ProName!=='string'||!x.ProName.trim()||x.ProName.length>80||
    typeof x.SPrice1!=='number'||!Number.isFinite(x.SPrice1)||x.SPrice1<0)throw deny();
  let duration=x.DurationMinutes;
  if(empId!==null){
    const ov=await db.request().input('emp',sql.Int,empId).input('id',sql.Int,l.proId).query<{DurationMinutes:number|null}>(`SELECT DurationMinutes FROM dbo.TblEmpServiceSettings WITH(HOLDLOCK) WHERE EmpID=@emp AND ProID=@id AND IsActive=1`);
    if(ov.recordset.length>1)throw deny();
    if(ov.recordset.length===1&&ov.recordset[0].DurationMinutes!==null)duration=ov.recordset[0].DurationMinutes;
  }
  if(!positive(duration)||duration>1440)throw deny();
  services.push({...l,proName:x.ProName,durationMinutes:duration,price:x.SPrice1});
 }
 const duration=services.reduce((sum,line)=>sum+line.qty*line.durationMinutes,0);
 if(!positive(duration)||duration>1440)throw deny();
 return {services,duration};
}
async function eligibleEmployees(tx:Transaction,tenant:string,branchId:number,day:string,empId:number|null){
 const r=await tx.request().input('tenant',sql.UniqueIdentifier,tenant).input('branch',sql.Int,branchId).input('day',sql.Date,day).input('emp',sql.Int,empId)
 .query<{EmpID:number;EmpName:string}>(`SELECT TOP(41) e.EmpID,e.EmpName FROM dbo.TblEmp e WITH(HOLDLOCK) WHERE e.TenantId=@tenant AND e.isActive=1 AND e.Job IN(N'حلاق',N'مساعد',N'Barber',N'barber')
  AND (@emp IS NULL OR e.EmpID=@emp) AND (
   EXISTS(SELECT 1 FROM dbo.TblEmpBranchAssignment a WITH(HOLDLOCK) JOIN dbo.TblBranch b WITH(HOLDLOCK) ON b.BranchID=a.BranchID AND b.IsActive=1
     WHERE a.EmpID=e.EmpID AND a.BranchID=@branch AND a.IsActive=1 AND a.EffectiveFrom<=@day AND (a.EffectiveTo IS NULL OR a.EffectiveTo>=@day))
   OR EXISTS(SELECT 1 FROM dbo.TblEmpTemporaryBranchTransfer t WITH(HOLDLOCK) JOIN dbo.TblBranch b WITH(HOLDLOCK) ON b.BranchID=t.ToBranchID AND b.IsActive=1
     WHERE t.EmpID=e.EmpID AND t.ToBranchID=@branch AND t.WorkDate=@day AND t.IsActive=1))
  ORDER BY e.EmpID`);
 if(r.recordset.length>40||r.recordset.some(x=>!positive(x.EmpID)||typeof x.EmpName!=='string'))throw deny();
 return r.recordset;
}
/** Advisory exact nearest: bounded read-only transaction over real eligible
 * branch employees, effective windows, current queue/booking/hold occupancy.
 * Roll it back before final employee/any-barber locking; nothing is reserved. */
async function planCandidate(db:ConnectionPool,tenant:string,branchId:number,empId:number|null,lines:readonly LineInput[],requestedStart:Date|null){
 const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const clock=await tx.request().query<{Now:Date}>('SELECT SYSUTCDATETIME() [Now]');const now=clock.recordset[0]?.Now;if(!(now instanceof Date)||!Number.isFinite(now.getTime()))throw deny();
  const day=getCairoBusinessDate(now),employees=await eligibleEmployees(tx,tenant,branchId,day,empId);
  let best:{employee:number;start:Date;duration:number;day:string}|null=null;
  for(const e of employees){
    let plan:Awaited<ReturnType<typeof exactPlan>>;
    try{plan=await exactPlan(tx,tenant,e.EmpID,lines);}catch(error){if(empId!==null)throw error;continue;}
    if(requestedStart){best={employee:e.EmpID,start:requestedStart,duration:plan.duration,day};break;}
    try{
     const schedule=await getEmployeeEffectiveSchedule({empId:e.EmpID,branchId,operationalDate:day,transaction:tx,installedSchemaOnly:true});
     if(!schedule?.isWorking||!schedule.effectiveWindows?.length)continue;
     const busy=await getEmployeeBusyIntervals({empId:e.EmpID,branchId,operationalDate:day,now,transaction:tx,installedSchemaOnly:true,schedule,rangeEndMs:schedule.shiftEndMs,defaultDuration:plan.duration});
     for(const window of schedule.effectiveWindows){
       const start=findEarliestAvailableInterval({busyIntervals:busy,candidateStart:new Date(Math.max(Math.ceil(now.getTime()/60000)*60000,window.startMs)),durationMinutes:plan.duration,maxSearchHours:24});
       if(!start||start.getTime()+plan.duration*60000>window.endMs)continue;
       if(!best||start.getTime()<best.start.getTime()||(start.getTime()===best.start.getTime()&&e.EmpID<best.employee))best={employee:e.EmpID,start,duration:plan.duration,day};
     }
    }catch(error){if(empId!==null)throw error;/* unknown employee availability is not an eligible alternative */}
  }
  if(!best)throw deny();return best;
 }finally{await tx.rollback();}
}
function parseRequestedStart(value:string|undefined){
 if(value===undefined)return null;
 if(typeof value!=='string'||!isBusinessDateString(value.slice(0,10))||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))throw deny();
 const date=new Date(value);if(!Number.isFinite(date.getTime()))throw deny();return date;
}
/** One canonical, signed, strictly scoped walk-in writer. Advisory nearest/simulation
 * supplies only candidate employee/time. All actual duration, client and occupancy
 * evidence is re-proved under the canonical employee lock and single SQL transaction.
 * No legacy fallback, no system-default service duration, no post-commit line writes. */
export async function createScopedExactQueueTicket(input:ScopedExactQueueInput):Promise<Result>{
 const {hooks,branchId}=input,tenant=hooks.tenantId,actor=hooks.actor,actorId=Number(actor.actorId);
 if(!cutScopedClaimsRequested(tenant)||actor.actorType!=='staff'||actor.tenantId?.toLowerCase()!==tenant.toLowerCase()||!positive(actorId)||String(actorId)!==String(actor.actorId)||![1,3].includes(branchId)||
    (input.empId!==null&&!positive(input.empId))||!['walk_in','operations_barber_header'].includes(input.source))throw deny();
 const lines=normalizeLines(input.services),expanded=lines.flatMap(l=>Array.from({length:l.qty},()=>l.proId));
 const db=await getPool();
 const requestedStart=parseRequestedStart(input.expectedStartAt),requestedEnd=parseRequestedStart(input.expectedEndAt);
 if((requestedStart===null)!==(requestedEnd===null)||input.empId===null&&requestedStart!==null)throw deny();
 const planned=await planCandidate(db,tenant,branchId,input.empId,lines,requestedStart);
 const empId=planned.employee,candidate=planned.start,advisoryExpected=parseRequestedStart(input.advisoryExpectedStartAt);
 if(advisoryExpected&&Math.abs(advisoryExpected.getTime()-candidate.getTime())>5*60000)throw deny();
 const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const clock=await tx.request().query<{Now:Date}>(`SELECT SYSUTCDATETIME() [Now]`);
  const now=clock.recordset[0]?.Now;if(!(now instanceof Date)||!Number.isFinite(now.getTime()))throw deny();
  const businessDate=getCairoBusinessDate(now);if(businessDate!==planned.day)throw deny();
  const employees=await eligibleEmployees(tx,tenant,branchId,businessDate,empId);if(employees.length!==1||employees[0].EmpID!==empId)throw deny();
  const empName=employees[0].EmpName,plan=await exactPlan(tx,tenant,empId,lines);if(plan.duration!==planned.duration)throw deny();
  const start=requestedStart?candidate:new Date(Math.max(candidate.getTime(),Math.ceil(now.getTime()/60000)*60000));
  const end=new Date(start.getTime()+plan.duration*60000);
  if(start.getTime()<now.getTime()||(requestedEnd&&requestedEnd.getTime()!==end.getTime()))throw deny();
  if(input.empId===null)await hooks.acquireAnyBarberLock(tx,branchId,start.getTime(),end.getTime(),hashServiceSet(expanded));
  const scoped={tenantId:tenant,branchId,empId,businessDate,startAt:start,endAt:end,durationMinutes:plan.duration};
  if(await assertScopedQueueCreateInTx(tx,scoped)!=='cut_enforce')throw deny();
  await hooks.assertEmployeeFree(tx,{employeeId:empId,startMs:start.getTime(),endMs:end.getTime(),operationalDate:businessDate,branchId});
  const customer=input.customer;
  let clientId=customer?.clientId??null,clientName=typeof customer?.name==='string'?customer.name.trim().slice(0,80)||null:null,phone:string|null=null;
  if(clientId!==null&&!positive(clientId))throw deny();
  if(clientId===null&&typeof customer?.phone==='string'&&customer.phone.trim()){
   const normalized=normalizePublicBookingPhone(customer.phone);if(!isUsableCustomerPhone(normalized))throw deny();
   clientId=await hooks.upsertCustomer(tx,{phone:normalized,displayName:clientName??normalized});if(!positive(clientId))throw deny();
  }
  if(clientId!==null){
   const c=await tx.request().input('id',sql.Int,clientId).input('tenant',sql.UniqueIdentifier,tenant).query<{ClientID:number;Name:string|null;Mobile:string|null}>(`SELECT ClientID,Name,Mobile FROM dbo.TblClient WITH(HOLDLOCK) WHERE ClientID=@id AND TenantId=@tenant`);
   if(c.recordset.length!==1||c.recordset[0].ClientID!==clientId)throw deny();clientName=c.recordset[0].Name;phone=c.recordset[0].Mobile;
  }
  const settings=await tx.request().input('br',sql.Int,branchId).query<{QueuePrefix:string;QueueStartNumber:number}>(`SELECT QueuePrefix,QueueStartNumber FROM dbo.QueueBookingSettings WITH(HOLDLOCK) WHERE BranchID=@br`);
  const setting=settings.recordset[0];if(settings.recordset.length!==1||!setting||typeof setting.QueuePrefix!=='string'||!setting.QueuePrefix.trim()||setting.QueuePrefix.length>20||!positive(setting.QueueStartNumber))throw deny();
  const counts=await tx.request().input('br',sql.Int,branchId).input('day',sql.Date,businessDate).input('initial',sql.Int,setting.QueueStartNumber-1).input('emp',sql.Int,empId).input('start',sql.DateTime2,start).query<{NextNum:number;WaitingCount:number}>(`
   SELECT ISNULL(MAX(TicketNumber),@initial)+1 NextNum,ISNULL(SUM(CASE WHEN EmpID=@emp AND Status IN(N'waiting',N'called',N'arrived',N'in_service') AND EstimatedStartTime<=@start THEN 1 ELSE 0 END),0) WaitingCount
   FROM dbo.QueueTickets WITH(UPDLOCK,HOLDLOCK) WHERE BranchID=@br AND QueueDate=@day`);
  const seq=counts.recordset[0];if(!seq||!positive(seq.NextNum)||!Number.isSafeInteger(seq.WaitingCount)||seq.WaitingCount<0)throw deny();
  const prefix=input.style==='operations'?'W':setting.QueuePrefix,ticketCode=input.style==='operations'?prefix+'-'+String(seq.NextNum).padStart(3,'0'):prefix+seq.NextNum;
  if(ticketCode.length>32)throw deny();
  const actorCol=normalizeQueueHistoryActorColumn((await tx.request().query<{ActorColumn:string}>(`SELECT CASE WHEN COL_LENGTH(N'dbo.QueueTicketHistory',N'ActionByUserID') IS NOT NULL THEN N'ActionByUserID' WHEN COL_LENGTH(N'dbo.QueueTicketHistory',N'UserID') IS NOT NULL THEN N'UserID' ELSE NULL END ActorColumn`)).recordset[0]?.ActorColumn);
  const createdTime=now.toLocaleTimeString('en-GB',{timeZone:'Africa/Cairo',hour12:false}),notes=typeof input.notes==='string'?input.notes.slice(0,500):clientId===null?clientName:null,wait=Math.max(0,Math.round((start.getTime()-now.getTime())/60000));
  const inserted=await tx.request().input('code',sql.NVarChar(32),ticketCode).input('number',sql.Int,seq.NextNum).input('prefix',sql.NVarChar(20),prefix)
   .input('client',sql.Int,clientId).input('emp',sql.Int,empId).input('branch',sql.Int,branchId).input('day',sql.Date,businessDate).input('created',sql.VarChar(8),createdTime)
   .input('source',sql.NVarChar(20),input.source==='operations_barber_header'?'ops_header':'walk_in').input('actor',sql.Int,actorId).input('notes',sql.NVarChar(500),notes)
   .input('start',sql.DateTime2,start).input('wait',sql.Int,wait).input('count',sql.Int,seq.WaitingCount).input('duration',sql.Int,plan.duration).query<{QueueTicketID:number}>(`
   INSERT dbo.QueueTickets(TicketCode,TicketNumber,TicketPrefix,ClientID,EmpID,BookingID,BranchID,QueueDate,CreatedTime,Status,Source,Priority,CreatedByUserID,Notes,EstimatedStartTime,EstimatedWaitMinutes,WaitingCountAtCreation,DurationMinutes)
    OUTPUT INSERTED.QueueTicketID VALUES(@code,@number,@prefix,@client,@emp,NULL,@branch,@day,@created,N'waiting',@source,0,@actor,@notes,@start,@wait,@count,@duration)`);
  const ticketId=inserted.recordset[0]?.QueueTicketID;if(!positive(ticketId))throw deny();
  for(const l of plan.services)await tx.request().input('id',sql.Int,ticketId).input('pro',sql.Int,l.proId).input('name',sql.NVarChar(80),l.proName)
   .input('qty',sql.Decimal(10,2),l.qty).input('dur',sql.Int,l.durationMinutes).input('price',sql.Decimal(12,2),l.price)
   .query(`INSERT dbo.QueueTicketServices(QueueTicketID,ProID,ProName,Qty,DurationMinutes,Price) VALUES(@id,@pro,@name,@qty,@dur,@price)`);
  await tx.request().input('id',sql.Int,ticketId).input('actor',sql.Int,actorId).query(`INSERT dbo.QueueTicketHistory(QueueTicketID,OldStatus,NewStatus,ActionType,[${actorCol}],Notes) VALUES(@id,NULL,N'waiting',N'created',@actor,NULL)`);
  await assertPersistedScopedQueueInTx(tx,scoped,ticketId);
  const proof=await tx.request().input('id',sql.Int,ticketId).input('actor',sql.Int,actorId).query(`SELECT ClientID,CreatedByUserID,BookingID FROM dbo.QueueTickets WITH(HOLDLOCK) WHERE QueueTicketID=@id;
    SELECT ProID,ProName,Qty,DurationMinutes,Price FROM dbo.QueueTicketServices WITH(HOLDLOCK) WHERE QueueTicketID=@id;
    SELECT COUNT(*) n FROM dbo.QueueTicketHistory WITH(HOLDLOCK) WHERE QueueTicketID=@id AND [${actorCol}]=@actor AND NewStatus=N'waiting'`);
  const rows=proof.recordsets as Array<Array<Record<string,unknown>>>;
  if(rows[0]?.length!==1||rows[0][0].ClientID!==clientId||rows[0][0].CreatedByUserID!==actorId||rows[0][0].BookingID!==null||rows[1]?.length!==plan.services.length||rows[2]?.[0]?.n!==1||
    plan.services.some(l=>rows[1].filter(x=>x.ProID===l.proId&&x.ProName===l.proName&&x.Qty===l.qty&&x.DurationMinutes===l.durationMinutes&&x.Price===l.price).length!==1))throw deny();
  const portCtx={queuePortHooks:hooks};
  await bridgeQueueCommitOccupancy(portCtx,tx,{employeeId:empId,startMs:start.getTime(),endMs:end.getTime(),queueTicketId:ticketId,locationId:branchId});
  await bridgeQueuePublishCreatedEvent(portCtx,tx,{queueTicketId:ticketId,ticketCode,branchId,empId});
  await tx.commit();
  try{const {AvailabilityMutationNotifier}=await import('@/lib/booking/AvailabilityMutationNotifier');await AvailabilityMutationNotifier.queueOccupancyChanged({employeeId:empId,businessDate,branchId,reason:'scoped_exact_queue_created'});}catch{/* after commit */}
  return {ok:true,ticketCode,ticketNumber:seq.NextNum,ticketPrefix:prefix,queueTicketId:ticketId,queueDate:businessDate,empId,empName,chairNumber:getChairNumber(empName),
    customer:{clientId,name:clientName,phone},services:plan.services,serviceDurationMinutes:plan.duration,estimatedStartTime:start.toISOString(),estimatedEndTime:end.toISOString(),
    estimatedWaitMinutes:wait,peopleBefore:seq.WaitingCount,waitingCountAtCreation:seq.WaitingCount,status:'waiting',createdAt:now.toISOString(),createdTime,notes};
 }catch(error){try{await tx.rollback();}catch{}throw error;}
}
