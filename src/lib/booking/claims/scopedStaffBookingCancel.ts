import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {readScopedCanonicalBookingInterval} from '@/lib/booking/arrivalDuration';
import {cutScopedClaimsModeConfigured,resolveCutScopedClaimModeInTx,assertExactScopedBookingClaimsInTx} from './cutScopedClaimsPolicy';
import {bindBookingSlotClaimTx} from './BookingSlotClaimSqlStore';
const deny=()=>Error('SCOPED_STAFF_CANCEL_UNPROVEN');
type Result={handled:false}|{handled:true;cancelled:boolean;empId:number;branchId:number;businessDate:string};
/** Staff approval is checked by the caller. Exact tenant/record binding and
 * terminal claim transition are independently checked inside caller transaction. */
export async function cancelScopedStaffBookingInTx(tx:Transaction,input:{bookingId:number;tenantId:string;branchId:number;userId:number;reason:string},env:NodeJS.ProcessEnv=process.env):Promise<Result>{
 if(!cutScopedClaimsModeConfigured(env))return {handled:false};
 if(!Number.isSafeInteger(input.bookingId)||input.bookingId<=0||!Number.isSafeInteger(input.userId)||input.userId<=0||
  typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>200)throw deny();
 const result=await tx.request().input('id',sql.Int,input.bookingId).query<{
  BranchID:number;AssignedEmpID:number;TenantId:string;Status:string;CancelReason:string|null;QueueTicketID:number|null;ConvertedInvID:number|null;ConvertedInvType:string|null;
  BookingDate:Date;StartTime:Date;EndTime:Date;PublicWorkDate:Date;PublicDayOffset:number;AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;BusinessDate:string;
 }>(`SELECT b.BranchID,b.AssignedEmpID,c.TenantId,b.Status,b.CancelReason,b.QueueTicketID,b.ConvertedInvID,b.ConvertedInvType,b.BookingDate,b.StartTime,b.EndTime,b.PublicWorkDate,b.PublicDayOffset,b.AbsoluteStartUtc,b.AbsoluteEndUtc,CONVERT(char(10),b.PublicWorkDate,23) BusinessDate
 FROM dbo.Bookings b WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=b.ClientID WHERE b.BookingID=@id`);
 const row=result.recordset[0];if(result.recordset.length!==1||!row)throw deny();
 const binding={tenantId:input.tenantId,branchId:row.BranchID,empId:row.AssignedEmpID};
 if(await resolveCutScopedClaimModeInTx(tx,binding,env)!=='cut_enforce')return {handled:false};
 if(input.branchId!==row.BranchID||String(row.TenantId).toLowerCase()!==input.tenantId.toLowerCase()||row.QueueTicketID!==null||row.ConvertedInvID!==null||row.ConvertedInvType!==null)throw deny();
 const interval=readScopedCanonicalBookingInterval(row);if(!interval)throw deny();
 const claims=bindBookingSlotClaimTx(tx),status=String(row.Status).toLowerCase();
 const response={handled:true as const,empId:row.AssignedEmpID,branchId:row.BranchID,businessDate:row.BusinessDate};
 if(['cancelled','canceled'].includes(status)){
  if(row.CancelReason!==input.reason||(await claims.listByBookingId(input.bookingId)).length!==0)throw deny();
  return {...response,cancelled:false};
 }
 if(!['pending','confirmed','rescheduled'].includes(status))throw deny();
 const deps=await tx.request().input('id',sql.Int,input.bookingId).query<{Blocked:number}>(`SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.QueueTickets WITH(HOLDLOCK) WHERE BookingID=@id AND Status NOT IN(N'cancelled',N'skipped',N'done',N'no_show'))
 OR EXISTS(SELECT 1 FROM dbo.TblBookingCashierHandoff WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'loaded',N'charged'))
 OR EXISTS(SELECT 1 FROM dbo.TblBookingAddonTransferRequest WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'assigned'))
 OR EXISTS(SELECT 1 FROM dbo.BookingOfferRedemption WITH(HOLDLOCK) WHERE BookingID=@id) THEN 1 ELSE 0 END Blocked`);
 if(deps.recordset.length!==1||deps.recordset[0]?.Blocked!==0)throw deny();
 await assertExactScopedBookingClaimsInTx(tx,{...binding,bookingId:input.bookingId,startAt:new Date(interval.startMs),endAt:new Date(interval.endMs)});
 const n=(await claims.listByBookingId(input.bookingId)).length;
 const changed=await tx.request().input('id',sql.Int,input.bookingId).input('old',sql.NVarChar(30),row.Status).input('why',sql.NVarChar(200),input.reason).query(`
 UPDATE dbo.Bookings SET Status=N'cancelled',CancelReason=@why,CancelledAt=GETDATE(),UpdatedAt=GETDATE()
 WHERE BookingID=@id AND Status=@old AND QueueTicketID IS NULL AND ConvertedInvID IS NULL AND ConvertedInvType IS NULL; SELECT @@ROWCOUNT n;`);
 if(Number(changed.recordset[0]?.n)!==1||await claims.deleteByBookingId(input.bookingId)!==n)throw deny();
 return {...response,cancelled:true};
}
