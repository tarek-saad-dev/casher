import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {getCairoBusinessDate} from '@/lib/businessDate';
import {readScopedCanonicalBookingInterval} from '@/lib/booking/arrivalDuration';
import {assertEmployeeIntervalAvailable} from '@/lib/scheduleIntegrity';
import {normalizeQueueHistoryActorColumn} from '@/lib/queue/queueTicketHistoryActor';
import {cutScopedClaimsModeConfigured,resolveCutScopedClaimModeInTx,assertExactScopedBookingClaimsInTx} from './cutScopedClaimsPolicy';
import {bindBookingSlotClaimTx} from './BookingSlotClaimSqlStore';
import {absoluteSlotStartsForInterval} from './slotClaimMath';

const deny=()=>Error('SCOPED_BOOKING_ARRIVAL_UNPROVEN');
type ArrivalResult={handled:false}|{handled:true;created:boolean;queueTicketId:number;ticketCode:string;estimatedStartTime:string;empId:number;branchId:number;businessDate:string};
/** Scope-only arrival: retain existing exact booking claims and atomically add linked queue occupancy. */
export async function arriveScopedBookingInTx(tx:Transaction,input:{bookingId:number;branchId:number;tenantId:string;userId:number;priority:number;notes?:string|null},env:NodeJS.ProcessEnv=process.env):Promise<ArrivalResult>{
 if(!cutScopedClaimsModeConfigured(env))return {handled:false};
 if(!Number.isSafeInteger(input.bookingId)||input.bookingId<=0)throw deny();
 const rs=await tx.request().input('id',sql.Int,input.bookingId).query<{
  BranchID:number;AssignedEmpID:number;ClientID:number;TenantId:string;Status:string;ConvertedInvID:number|null;ConvertedInvType:string|null;
  QueueTicketID:number|null;BookingDate:Date;StartTime:Date;EndTime:Date;PublicWorkDate:Date;PublicDayOffset:number;AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;BusinessDate:string;Now:Date;Notes:string|null;
 }>(`SELECT b.BranchID,b.AssignedEmpID,b.ClientID,c.TenantId,b.Status,b.ConvertedInvID,b.ConvertedInvType,b.QueueTicketID,b.Notes,
    b.BookingDate,b.StartTime,b.EndTime,b.PublicWorkDate,b.PublicDayOffset,b.AbsoluteStartUtc,b.AbsoluteEndUtc,CONVERT(char(10),b.PublicWorkDate,23) BusinessDate,
    SYSUTCDATETIME() [Now] FROM dbo.Bookings b WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=b.ClientID WHERE b.BookingID=@id`);
 const row=rs.recordset[0];if(rs.recordset.length!==1||!row)throw deny();
 const binding={tenantId:input.tenantId,branchId:row.BranchID,empId:row.AssignedEmpID};
 if(await resolveCutScopedClaimModeInTx(tx,binding,env)!=='cut_enforce')return {handled:false};
 if(row.BranchID!==input.branchId||String(row.TenantId).toLowerCase()!==input.tenantId.toLowerCase()||
  row.ConvertedInvID!==null||row.ConvertedInvType!==null||!Number.isSafeInteger(input.userId)||input.userId<=0||input.priority!==1)throw deny();
 const canonical=readScopedCanonicalBookingInterval(row),now=new Date(row.Now),businessDate=row.BusinessDate;
 if(!canonical||canonical.durationMinutes>1440||businessDate!==getCairoBusinessDate(now))throw deny();
 const startAt=new Date(canonical.startMs),endAt=new Date(canonical.endMs),claimBinding={...binding,bookingId:input.bookingId,startAt,endAt};
 await assertExactScopedBookingClaimsInTx(tx,claimBinding);
 const response={handled:true as const,empId:row.AssignedEmpID,branchId:row.BranchID,businessDate};
 const queues=await tx.request().input('id',sql.Int,input.bookingId).query<{QueueTicketID:number;TicketCode:string;BranchID:number;EmpID:number;ClientID:number;Status:string;DurationMinutes:number;QueueDate:string;EstimatedStartTime:Date}>(`
  SELECT QueueTicketID,TicketCode,BranchID,EmpID,ClientID,Status,DurationMinutes,CONVERT(char(10),QueueDate,23) QueueDate,EstimatedStartTime
  FROM dbo.QueueTickets WITH(UPDLOCK,HOLDLOCK) WHERE BookingID=@id AND Status NOT IN(N'cancelled',N'skipped',N'done',N'no_show')`);
 if(queues.recordset.length){
   const q=queues.recordset[0];
   if(queues.recordset.length!==1||row.QueueTicketID!==q.QueueTicketID||!['queued','in_service'].includes(row.Status)||
     q.BranchID!==row.BranchID||q.EmpID!==row.AssignedEmpID||q.ClientID!==row.ClientID||q.QueueDate!==businessDate||
     q.DurationMinutes!==canonical.durationMinutes||!q.TicketCode||!Number.isFinite(new Date(q.EstimatedStartTime).getTime()))throw deny();
   return {...response,created:false,queueTicketId:q.QueueTicketID,ticketCode:q.TicketCode,estimatedStartTime:new Date(q.EstimatedStartTime).toISOString()};
 }
 if(row.QueueTicketID!==null||!['pending','confirmed','rescheduled','arrived','queued'].includes(row.Status))throw deny();
 const dependency=await tx.request().input('id',sql.Int,input.bookingId).query<{Blocked:number}>(`
 SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.TblBookingCashierHandoff WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'loaded',N'charged'))
 OR EXISTS(SELECT 1 FROM dbo.TblBookingAddonTransferRequest WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'assigned')) THEN 1 ELSE 0 END Blocked`);
 if(dependency.recordset.length!==1||dependency.recordset[0]?.Blocked!==0)throw deny();
 const lines=await tx.request().input('id',sql.Int,input.bookingId).input('tenant',sql.UniqueIdentifier,input.tenantId).query<{ProID:number;EmpID:number|null;DurationMinutes:number;Qty:number;Price:number;ProName:string}>(`
 SELECT bs.ProID,bs.EmpID,bs.DurationMinutes,bs.Qty,bs.Price,p.ProName FROM dbo.BookingServices bs WITH(HOLDLOCK)
 LEFT JOIN dbo.TblPro p WITH(HOLDLOCK) ON p.ProID=bs.ProID AND p.TenantId=@tenant WHERE bs.BookingID=@id`);
 if(!lines.recordset.length||lines.recordset.some(l=>!l.ProName||(l.EmpID!==null&&l.EmpID!==row.AssignedEmpID)||!Number.isSafeInteger(l.Qty)||l.Qty<1||!Number.isSafeInteger(l.DurationMinutes)||l.DurationMinutes<1||!Number.isFinite(l.Price)||l.Price<0)||
    lines.recordset.reduce((sum,l)=>sum+l.Qty*l.DurationMinutes,0)!==canonical.durationMinutes)throw deny();
 // Early arrivals retain original time; late arrivals must prove the entire actual remaining slot.
 const est=new Date(Math.max(canonical.startMs,Math.ceil(now.getTime()/60000)*60000)),estEnd=new Date(est.getTime()+canonical.durationMinutes*60000);
 const slots=absoluteSlotStartsForInterval({startAt:est,endAt:estEnd});
 if(!slots.length||slots.length>289)throw deny();
 const conflicts=await bindBookingSlotClaimTx(tx).listByEmpSlots({empId:row.AssignedEmpID,slotStartsUtcMs:slots});
 if(conflicts.some(c=>!(c.bookingId===input.bookingId&&c.claimType==='BOOKING')&&(c.claimType!=='HOLD'||c.expiresAtUtcMs===null||c.expiresAtUtcMs>now.getTime())))throw deny();
 await assertEmployeeIntervalAvailable({empId:row.AssignedEmpID,branchId:row.BranchID,operationalDate:businessDate,startAt:est,endAt:estEnd,excludeBookingId:input.bookingId,transaction:tx,installedSchemaOnly:true});
 const settings=await tx.request().input('br',sql.Int,row.BranchID).query<{QueuePrefix:string;QueueStartNumber:number}>(`SELECT QueuePrefix,QueueStartNumber FROM dbo.QueueBookingSettings WITH(HOLDLOCK) WHERE BranchID=@br`);
 const setting=settings.recordset[0];
 if(settings.recordset.length!==1||!setting||typeof setting.QueuePrefix!=='string'||!setting.QueuePrefix.trim()||setting.QueuePrefix.length>20||
   !Number.isSafeInteger(setting.QueueStartNumber)||setting.QueueStartNumber<1)throw deny();
 const count=await tx.request().input('br',sql.Int,row.BranchID).input('day',sql.Date,businessDate).input('initial',sql.Int,setting.QueueStartNumber-1).input('emp',sql.Int,row.AssignedEmpID).query<{NextNum:number;WaitingCount:number}>(`
  SELECT ISNULL(MAX(TicketNumber),@initial)+1 NextNum,ISNULL(SUM(CASE WHEN EmpID=@emp AND Status IN(N'waiting',N'called',N'arrived',N'in_service') THEN 1 ELSE 0 END),0) WaitingCount
  FROM dbo.QueueTickets WITH(UPDLOCK,HOLDLOCK) WHERE BranchID=@br AND QueueDate=@day`);
 const seq=count.recordset[0];if(!seq||!Number.isSafeInteger(seq.NextNum)||seq.NextNum<1)throw deny();
 const ticketCode=setting.QueuePrefix+seq.NextNum;
 const actor=await tx.request().query<{ActorColumn:string}>(`SELECT CASE WHEN COL_LENGTH('dbo.QueueTicketHistory','ActionByUserID') IS NOT NULL THEN N'ActionByUserID'
 WHEN COL_LENGTH('dbo.QueueTicketHistory','UserID') IS NOT NULL THEN N'UserID' ELSE NULL END ActorColumn`);
 const actorCol=normalizeQueueHistoryActorColumn(actor.recordset[0]?.ActorColumn);
 const ticket=await tx.request().input('code',sql.NVarChar(32),ticketCode).input('num',sql.Int,seq.NextNum).input('prefix',sql.NVarChar(20),setting.QueuePrefix)
 .input('client',sql.Int,row.ClientID).input('emp',sql.Int,row.AssignedEmpID).input('bid',sql.Int,input.bookingId).input('br',sql.Int,row.BranchID)
 .input('day',sql.Date,businessDate).input('created',sql.VarChar(8),now.toLocaleTimeString('en-GB',{timeZone:'Africa/Cairo',hour12:false}))
 .input('user',sql.Int,input.userId).input('notes',sql.NVarChar(500),typeof input.notes==='string'?input.notes.slice(0,500):row.Notes)
 .input('est',sql.DateTime2,est).input('wait',sql.Int,Math.max(0,Math.round((est.getTime()-now.getTime())/60000))).input('count',sql.Int,seq.WaitingCount)
 .input('duration',sql.Int,canonical.durationMinutes).query<{QueueTicketID:number}>(`
 INSERT dbo.QueueTickets(TicketCode,TicketNumber,TicketPrefix,ClientID,EmpID,BookingID,BranchID,QueueDate,CreatedTime,Status,Source,Priority,CreatedByUserID,Notes,EstimatedStartTime,EstimatedWaitMinutes,WaitingCountAtCreation,DurationMinutes)
 OUTPUT INSERTED.QueueTicketID VALUES(@code,@num,@prefix,@client,@emp,@bid,@br,@day,@created,N'waiting',N'booking',1,@user,@notes,@est,@wait,@count,@duration)`);
 const id=ticket.recordset[0]?.QueueTicketID;if(!Number.isSafeInteger(id)||id<=0)throw deny();
 for(const line of lines.recordset)await tx.request().input('id',sql.Int,id).input('pro',sql.Int,line.ProID).input('name',sql.NVarChar(80),line.ProName)
  .input('qty',sql.Decimal(10,2),line.Qty).input('dur',sql.Int,line.DurationMinutes).input('price',sql.Decimal(10,2),line.Price)
  .query('INSERT dbo.QueueTicketServices(QueueTicketID,ProID,ProName,Qty,DurationMinutes,Price) VALUES(@id,@pro,@name,@qty,@dur,@price)');
 await tx.request().input('id',sql.Int,id).input('user',sql.Int,input.userId).query(`
 INSERT dbo.QueueTicketHistory(QueueTicketID,OldStatus,NewStatus,ActionType,[${actorCol}],Notes) VALUES(@id,NULL,N'waiting',N'booking_arrived',@user,NULL)`);
 const changed=await tx.request().input('bid',sql.Int,input.bookingId).input('id',sql.Int,id).input('old',sql.NVarChar(30),row.Status).query(`
 UPDATE dbo.Bookings SET Status=N'queued',QueueTicketID=@id,UpdatedAt=GETDATE() WHERE BookingID=@bid AND Status=@old AND QueueTicketID IS NULL AND ConvertedInvID IS NULL AND ConvertedInvType IS NULL; SELECT @@ROWCOUNT n;`);
 if(Number(changed.recordset[0]?.n)!==1)throw deny();
 await assertExactScopedBookingClaimsInTx(tx,claimBinding);
 return {...response,created:true,queueTicketId:id,ticketCode,estimatedStartTime:est.toISOString()};
}
