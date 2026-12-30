import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {readScopedCanonicalBookingInterval} from '@/lib/booking/arrivalDuration';
import {cutScopedClaimsModeConfigured,assertExactScopedBookingClaimsInTx} from './cutScopedClaimsPolicy';
import {bindBookingSlotClaimTx} from './BookingSlotClaimSqlStore';
import {assertScopedAffectedActorInTx,type ScopedAffectedStaffActor} from './scopedAffectedActor';
const deny=()=>Error('SCOPED_STAFF_STATUS_UNPROVEN');
export async function mutateScopedStaffBookingStatusInTx(tx:Transaction,input:{bookingId:number;actor:ScopedAffectedStaffActor;userId:number;action:'confirm'|'no_show'},env:NodeJS.ProcessEnv=process.env){
 if(!cutScopedClaimsModeConfigured(env))return {handled:false as const};
 const actor=await assertScopedAffectedActorInTx(tx,input,env);if(!actor.handled)return {handled:false as const};
 const result=await tx.request().input('id',sql.Int,input.bookingId).query<{
  BranchID:number;AssignedEmpID:number;Status:string;QueueTicketID:number|null;ConvertedInvID:number|null;ConvertedInvType:string|null;
  BookingDate:Date;StartTime:Date;EndTime:Date;PublicWorkDate:Date;PublicDayOffset:number;AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;BusinessDate:string;NowUtc:Date;
 }>(`SELECT BranchID,AssignedEmpID,Status,QueueTicketID,ConvertedInvID,ConvertedInvType,BookingDate,StartTime,EndTime,PublicWorkDate,PublicDayOffset,AbsoluteStartUtc,AbsoluteEndUtc,CONVERT(char(10),PublicWorkDate,23) BusinessDate,SYSUTCDATETIME() NowUtc
 FROM dbo.Bookings WITH(UPDLOCK,HOLDLOCK) WHERE BookingID=@id`);
 const row=result.recordset[0];if(result.recordset.length!==1||!row||row.BranchID!==actor.branchId||row.AssignedEmpID!==actor.empId||row.QueueTicketID!==null||row.ConvertedInvID!==null||row.ConvertedInvType!==null)throw deny();
 const interval=readScopedCanonicalBookingInterval(row);if(!interval)throw deny();
 const next=input.action==='confirm'?'confirmed':'no_show',status=String(row.Status).toLowerCase();
 const claims=bindBookingSlotClaimTx(tx),response={handled:true as const,empId:row.AssignedEmpID,branchId:row.BranchID,businessDate:row.BusinessDate};
 if(status==='no_show'&&next==='no_show'){
  if((await claims.listByBookingId(input.bookingId)).length!==0)throw deny();
  return {...response,changed:false};
 }
 if(!['pending','confirmed','rescheduled'].includes(status))throw deny();
 const deps=await tx.request().input('id',sql.Int,input.bookingId).query<{Blocked:number}>(`SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.QueueTickets WITH(HOLDLOCK) WHERE BookingID=@id AND Status NOT IN(N'cancelled',N'skipped',N'done',N'no_show'))
 OR EXISTS(SELECT 1 FROM dbo.TblBookingCashierHandoff WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'loaded',N'charged'))
 OR EXISTS(SELECT 1 FROM dbo.TblBookingAddonTransferRequest WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'assigned'))
 OR EXISTS(SELECT 1 FROM dbo.BookingOfferRedemption WITH(HOLDLOCK) WHERE BookingID=@id) THEN 1 ELSE 0 END Blocked`);
 if(deps.recordset.length!==1||deps.recordset[0]?.Blocked!==0)throw deny();
 await assertExactScopedBookingClaimsInTx(tx,{tenantId:input.actor.tenantId,branchId:actor.branchId,empId:actor.empId,bookingId:input.bookingId,startAt:new Date(interval.startMs),endAt:new Date(interval.endMs)});
 if(status===next)return {...response,changed:false};
 if(next==='no_show'&&(!row.NowUtc||!Number.isFinite(new Date(row.NowUtc).getTime())||new Date(row.NowUtc).getTime()<interval.startMs))throw deny();
 const n=(await claims.listByBookingId(input.bookingId)).length;
 const changed=await tx.request().input('id',sql.Int,input.bookingId).input('old',sql.NVarChar(30),row.Status).input('next',sql.NVarChar(30),next).query(`
 UPDATE dbo.Bookings SET Status=@next,UpdatedAt=GETDATE()
 WHERE BookingID=@id AND Status=@old AND QueueTicketID IS NULL AND ConvertedInvID IS NULL AND ConvertedInvType IS NULL; SELECT @@ROWCOUNT n;`);
 if(Number(changed.recordset[0]?.n)!==1||(next==='no_show'&&await claims.deleteByBookingId(input.bookingId)!==n))throw deny();
 return {...response,changed:true};
}
