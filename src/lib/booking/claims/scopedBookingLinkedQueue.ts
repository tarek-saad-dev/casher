import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {cutScopedClaimsModeConfigured,assertExactScopedBookingClaimsInTx} from './cutScopedClaimsPolicy';
import {assertScopedAffectedActorInTx,type ScopedAffectedStaffActor} from './scopedAffectedActor';
import {readScopedCanonicalBookingInterval} from '@/lib/booking/arrivalDuration';
import {bindBookingSlotClaimTx} from './BookingSlotClaimSqlStore';
import {mutateScopedQueueInTx} from './scopedQueueLifecycle';
const deny=()=>Error('SCOPED_BOOKING_LINKED_QUEUE_UNPROVEN');
/** Only the actual existing linked queue may transition. No inferred ticket,
 * direct status patch, invoice or guessed no-queue conversion. */
export async function mutateScopedBookingLinkedQueueInTx(tx:Transaction,input:{bookingId:number;actor:ScopedAffectedStaffActor;userId:number;action:'start_service'|'complete'}){
 if(!cutScopedClaimsModeConfigured())return {handled:false as const};
 const admitted=await assertScopedAffectedActorInTx(tx,input);if(!admitted.handled)return {handled:false as const};
 const r=await tx.request().input('id',sql.Int,input.bookingId).query<{
  BranchID:number;AssignedEmpID:number;ClientID:number;QueueTicketID:number|null;Status:string;ConvertedInvID:number|null;ConvertedInvType:string|null;
  BookingDate:Date;StartTime:Date;EndTime:Date;PublicWorkDate:Date;PublicDayOffset:number;AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;
  TicketBookingID:number|null;TicketBranch:number|null;TicketEmp:number|null;TicketClient:number|null;TicketStatus:string|null;BusinessDate:string;
 }>(`SELECT b.BranchID,b.AssignedEmpID,b.ClientID,b.QueueTicketID,b.Status,b.ConvertedInvID,b.ConvertedInvType,b.BookingDate,b.StartTime,b.EndTime,b.PublicWorkDate,b.PublicDayOffset,b.AbsoluteStartUtc,b.AbsoluteEndUtc,
 q.BookingID TicketBookingID,q.BranchID TicketBranch,q.EmpID TicketEmp,q.ClientID TicketClient,q.Status TicketStatus,CONVERT(char(10),q.QueueDate,23) BusinessDate
 FROM dbo.Bookings b WITH(UPDLOCK,HOLDLOCK) LEFT JOIN dbo.QueueTickets q WITH(UPDLOCK,HOLDLOCK) ON q.QueueTicketID=b.QueueTicketID WHERE b.BookingID=@id`);
 const b=r.recordset[0];if(r.recordset.length!==1||!b||b.BranchID!==admitted.branchId||b.AssignedEmpID!==admitted.empId||b.ClientID!==admitted.clientId||
  !Number.isSafeInteger(b.QueueTicketID)||Number(b.QueueTicketID)<1||b.TicketBookingID!==input.bookingId||b.TicketBranch!==b.BranchID||b.TicketEmp!==b.AssignedEmpID||b.TicketClient!==b.ClientID)throw deny();
 const interval=readScopedCanonicalBookingInterval(b);if(!interval||b.BusinessDate!==b.PublicWorkDate.toISOString().slice(0,10))throw deny();
 const converted=b.ConvertedInvID!==null||b.ConvertedInvType!==null;
 if(converted&&(b.ConvertedInvID===null||b.ConvertedInvType===null))throw deny();
 const status=String(b.Status).toLowerCase(),queue=String(b.TicketStatus).toLowerCase(),start=input.action==='start_service',next=start?'in_service':'done',nextBooking=start?'in_service':'completed';
 const claims=bindBookingSlotClaimTx(tx);
 if(queue===next){
   if(status!==nextBooking)throw deny();
   if(start){
    if(converted)throw deny();
    await assertExactScopedBookingClaimsInTx(tx,{tenantId:input.actor.tenantId,branchId:b.BranchID,empId:b.AssignedEmpID,bookingId:input.bookingId,startAt:new Date(interval.startMs),endAt:new Date(interval.endMs)});
   }else{
    if((await claims.listByBookingId(input.bookingId)).length!==0)throw deny();
    if(converted){
      const proof=await tx.request().input('inv',sql.Int,b.ConvertedInvID!).input('type',sql.NVarChar(20),b.ConvertedInvType!).query<{BranchID:number;ClientID:number}>(`SELECT BranchID,ClientID FROM dbo.TblinvServHead WITH(HOLDLOCK) WHERE invID=@inv AND invType=@type`);
      if(proof.recordset.length!==1||proof.recordset[0].BranchID!==b.BranchID||proof.recordset[0].ClientID!==b.ClientID)throw deny();
    }
   }
   return {handled:true as const,changed:false,empId:b.AssignedEmpID,branchId:b.BranchID,businessDate:b.BusinessDate};
 }
 if(start?(converted||!['queued','arrived'].includes(status)||!['waiting','called','arrived'].includes(queue)):
    (queue!=='in_service'||(converted?status!=='completed':status!=='in_service')))throw deny();
 const result=await mutateScopedQueueInTx(tx,{ticketId:b.QueueTicketID!,branchId:b.BranchID,tenantId:input.actor.tenantId,userId:input.userId,action:next});
 if(!result.handled||!result.changed||result.newStatus!==next)throw deny();
 const proof=await tx.request().input('id',sql.Int,input.bookingId).query<{Status:string;QueueTicketID:number}>(`SELECT Status,QueueTicketID FROM dbo.Bookings WITH(HOLDLOCK) WHERE BookingID=@id`);
 if(proof.recordset.length!==1||proof.recordset[0].Status!==nextBooking||proof.recordset[0].QueueTicketID!==b.QueueTicketID)throw deny();
 if(!start&&(await claims.listByBookingId(input.bookingId)).length!==0)throw deny();
 return {handled:true as const,changed:true,empId:b.AssignedEmpID,branchId:b.BranchID,businessDate:b.BusinessDate};
}
