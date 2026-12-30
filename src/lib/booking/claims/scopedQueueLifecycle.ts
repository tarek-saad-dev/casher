import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {cutScopedClaimsModeConfigured,resolveCutScopedClaimModeInTx,assertExactScopedBookingClaimsInTx} from './cutScopedClaimsPolicy';
import {bindBookingSlotClaimTx} from './BookingSlotClaimSqlStore';
import {absoluteSlotStartsForInterval} from './slotClaimMath';
import {assertEmployeeIntervalAvailable} from '@/lib/scheduleIntegrity';
import {normalizeQueueHistoryActorColumn} from '@/lib/queue/queueTicketHistoryActor';
export type ScopedQueueMutation={ticketId:number;branchId:number;tenantId:string|null|undefined;userId:number;action:string;transferEmpId?:number;notes?:string|null;forceAnnounce?:boolean};
const deny=()=>Error('SCOPED_QUEUE_UNPROVEN');
const transitions:Record<string,readonly string[]>={waiting:['called','in_service','no_show'],called:['arrived','in_service','skipped'],arrived:['in_service'],in_service:['done'],skipped:['waiting','called']};
const timeCols:Record<string,string>={called:'CalledAt',arrived:'ArrivedAt',in_service:'ServiceStartedAt',done:'ServiceEndedAt'};
const actionNames:Record<string,string>={in_service:'start_service',waiting:'reschedule'};
export async function mutateScopedQueueInTx(tx:Transaction,input:ScopedQueueMutation,env:NodeJS.ProcessEnv=process.env):Promise<{handled:true;newStatus:string;changed:boolean;empId:number;previousEmpId:number;branchId:number;businessDate:string}|{handled:false}>{
  if(!cutScopedClaimsModeConfigured(env))return {handled:false};
  const r=await tx.request().input('id',sql.Int,input.ticketId).query<{
    Status:string;BranchID:number;EmpID:number;BookingID:number|null;ClientID:number|null;QueueDate:string;EstimatedStartTime:Date;ServiceStartedAt:Date|null;DurationMinutes:number;Now:Date;
  }>(`SELECT Status,BranchID,EmpID,BookingID,ClientID,CONVERT(char(10),QueueDate,23) QueueDate,EstimatedStartTime,ServiceStartedAt,DurationMinutes,
      DATEADD(second,DATEDIFF(second,CONVERT(datetime2,'2000-01-01'),SYSUTCDATETIME()),CONVERT(datetime2,'2000-01-01')) AS Now
      FROM dbo.QueueTickets WITH(UPDLOCK,HOLDLOCK) WHERE QueueTicketID=@id`);
  const row=r.recordset[0];if(r.recordset.length!==1||!row)throw deny();
  const binding={tenantId:input.tenantId,branchId:row.BranchID,empId:row.EmpID};
  if(await resolveCutScopedClaimModeInTx(tx,binding,env)!=='cut_enforce')return {handled:false};
  if(input.branchId!==row.BranchID||!Number.isSafeInteger(input.userId)||input.userId<=0||
    !Number.isSafeInteger(row.DurationMinutes)||row.DurationMinutes<1||row.DurationMinutes>1440)throw deny();
  const old=String(row.Status).toLowerCase(),action=input.action;
  const transfer=action==='transfer',announce=action==='announce',next=transfer?old:announce?'called':action;
  const response={handled:true as const,newStatus:next,empId:transfer?Number(input.transferEmpId):row.EmpID,previousEmpId:row.EmpID,branchId:row.BranchID,businessDate:row.QueueDate};
  if(announce&&!['waiting','called'].includes(old))throw deny();
  if(transfer){
    if(!['waiting','called','arrived'].includes(old)||row.BookingID!==null||!Number.isSafeInteger(input.transferEmpId)||Number(input.transferEmpId)<=0)throw deny();
    if(input.transferEmpId===row.EmpID)return {...response,changed:false};
    if(await resolveCutScopedClaimModeInTx(tx,{...binding,empId:input.transferEmpId!},env)!=='cut_enforce')throw deny();
  }else if(old===next&&!(announce&&input.forceAnnounce===true))return {...response,changed:false};
  else if(!(old===next&&announce&&input.forceAnnounce===true)&&!(transitions[old]??[]).includes(next))throw deny(); // cancellation uses canonical cancel core.
  let linked:{bookingId:number;startAt:Date;endAt:Date;status:string;ownerKey:string|null;converted:boolean}|null=null;
  if(row.BookingID!==null){
    if(['skipped','no_show','waiting'].includes(next))throw deny();
    const b=await tx.request().input('id',sql.Int,row.BookingID).query<{BranchID:number;AssignedEmpID:number;ClientID:number;Status:string;ConvertedInvID:number|null;ConvertedInvType:string|null;QueueTicketID:number|null;AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;TenantId:string}>(`
      SELECT b.BranchID,b.AssignedEmpID,b.ClientID,b.Status,b.ConvertedInvID,b.ConvertedInvType,b.QueueTicketID,b.AbsoluteStartUtc,b.AbsoluteEndUtc,c.TenantId
      FROM dbo.Bookings b WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=b.ClientID WHERE b.BookingID=@id`);
    const x=b.recordset[0];if(b.recordset.length!==1||!x||x.BranchID!==row.BranchID||x.AssignedEmpID!==row.EmpID||x.ClientID!==row.ClientID||
      (x.QueueTicketID!==null&&x.QueueTicketID!==input.ticketId)||!x.AbsoluteStartUtc||!x.AbsoluteEndUtc)throw deny();
    if(await resolveCutScopedClaimModeInTx(tx,{...binding,tenantId:x.TenantId},env)!=='cut_enforce')throw deny();
    const startAt=new Date(x.AbsoluteStartUtc),endAt=new Date(x.AbsoluteEndUtc);
    const converted=x.ConvertedInvID!==null||x.ConvertedInvType!==null;
    let ownerKey:string|null=null;
    if(converted){
      // A cashier can post before actual service ends; queue remains authoritative until done.
      if(next!=='done'||old!=='in_service'||x.Status!=='completed'||x.QueueTicketID!==input.ticketId||
        x.ConvertedInvID===null||x.ConvertedInvType===null)throw deny();
      const invoice=await tx.request().input('inv',sql.Int,x.ConvertedInvID).input('type',sql.NVarChar(20),x.ConvertedInvType)
        .query<{BranchID:number;ClientID:number}>(`SELECT BranchID,ClientID FROM dbo.TblinvServHead WITH(UPDLOCK,HOLDLOCK) WHERE invID=@inv AND invType=@type`);
      if(invoice.recordset.length!==1||invoice.recordset[0].BranchID!==row.BranchID||invoice.recordset[0].ClientID!==row.ClientID||
        (await bindBookingSlotClaimTx(tx).listByBookingId(row.BookingID)).length!==0)throw deny();
    }else{
      if(!['confirmed','pending','rescheduled','arrived','queued','in_service'].includes(String(x.Status).toLowerCase()))throw deny();
      ownerKey=await assertExactScopedBookingClaimsInTx(tx,{...binding,bookingId:row.BookingID,startAt,endAt});
    }
    linked={bookingId:row.BookingID,startAt,endAt,status:x.Status,ownerKey,converted};
  }
  const start=next==='in_service'?new Date(row.Now):new Date(row.EstimatedStartTime);
  if(next==='done'){
    if(!row.ServiceStartedAt||!Number.isFinite(new Date(row.ServiceStartedAt).getTime())||new Date(row.ServiceStartedAt)>new Date(row.Now))throw deny();
  }else if(transfer||['waiting','called','arrived','in_service'].includes(next)){
    if(!Number.isFinite(start.getTime()))throw deny();
    const end=new Date(start.getTime()+row.DurationMinutes*60000),employee=transfer?input.transferEmpId!:row.EmpID;
    const slots=absoluteSlotStartsForInterval({startAt:start,endAt:end});if(!slots.length||slots.length>289)throw deny();
    const claims=await bindBookingSlotClaimTx(tx).listByEmpSlots({empId:employee,slotStartsUtcMs:slots});
    if(claims.some(c=>!(linked&&c.bookingId===linked.bookingId&&c.claimType==='BOOKING')&&
      (c.claimType!=='HOLD'||c.expiresAtUtcMs===null||c.expiresAtUtcMs>Date.now())))throw deny();
    await assertEmployeeIntervalAvailable({empId:employee,branchId:row.BranchID,operationalDate:row.QueueDate,startAt:start,endAt:end,
      excludeQueueTicketId:input.ticketId,excludeBookingId:linked?.bookingId,transaction:tx,installedSchemaOnly:true});
  }
  const actor=await tx.request().query<{ActorColumn:string;HasAnnouncedAt:number}>(`SELECT CASE WHEN COL_LENGTH('dbo.QueueTicketHistory','ActionByUserID') IS NOT NULL THEN N'ActionByUserID'
      WHEN COL_LENGTH('dbo.QueueTicketHistory','UserID') IS NOT NULL THEN N'UserID' ELSE NULL END AS ActorColumn,CASE WHEN COL_LENGTH('dbo.QueueTickets','AnnouncedAt') IS NOT NULL THEN 1 ELSE 0 END HasAnnouncedAt`);
  const actorCol=normalizeQueueHistoryActorColumn(actor.recordset[0]?.ActorColumn);
  const changed=await tx.request().input('id',sql.Int,input.ticketId).input('old',sql.NVarChar(30),row.Status)
    .input('next',sql.NVarChar(30),next).input('emp',sql.Int,transfer?input.transferEmpId!:row.EmpID)
    .input('notes',sql.NVarChar(500),typeof input.notes==='string'?input.notes.slice(0,500):null)
    .input('now',sql.DateTime2,row.Now).query(`
      UPDATE dbo.QueueTickets SET EmpID=@emp,Status=@next,Notes=COALESCE(@notes,Notes),UpdatedAt=GETDATE()
       ${!transfer&&timeCols[next]?','+timeCols[next]+'=@now':''}
       ${announce&&actor.recordset[0]?.HasAnnouncedAt===1?',AnnouncedAt=@now':''}
      WHERE QueueTicketID=@id AND Status=@old;SELECT @@ROWCOUNT n;`);
  if(Number(changed.recordset[0]?.n)!==1)throw deny();
  await tx.request().input('id',sql.Int,input.ticketId).input('old',sql.NVarChar(30),old).input('next',sql.NVarChar(30),next)
    .input('action',sql.NVarChar(30),transfer?'transfer':announce?'announce':actionNames[next]??next).input('user',sql.Int,input.userId)
    .input('notes',sql.NVarChar(500),typeof input.notes==='string'?input.notes.slice(0,500):null)
    .query(`INSERT dbo.QueueTicketHistory(QueueTicketID,OldStatus,NewStatus,ActionType,[${actorCol}],Notes) VALUES(@id,@old,@next,@action,@user,@notes);
      IF @old<>@next AND OBJECT_ID(N'dbo.QueueTicketStatusHistory',N'U') IS NOT NULL
      INSERT dbo.QueueTicketStatusHistory(QueueTicketID,OldStatus,NewStatus,ChangedByUserID,Source,Notes) VALUES(@id,@old,@next,@user,N'operator',@notes);`);
  if(linked&&!linked.converted&&(next==='in_service'||next==='done')){
    const upd=await tx.request().input('id',sql.Int,linked.bookingId).input('old',sql.NVarChar(30),linked.status).input('next',sql.NVarChar(30),next==='done'?'completed':'in_service')
      .query('UPDATE dbo.Bookings SET Status=@next,UpdatedAt=GETDATE() WHERE BookingID=@id AND Status=@old AND ConvertedInvID IS NULL AND ConvertedInvType IS NULL; SELECT @@ROWCOUNT n;');
    if(Number(upd.recordset[0]?.n)!==1)throw deny();
    if(next==='done'){const claims=bindBookingSlotClaimTx(tx),n=(await claims.listByBookingId(linked.bookingId)).length;if(await claims.deleteByBookingId(linked.bookingId)!==n)throw deny();}
  }
  return {...response,changed:true};
}
