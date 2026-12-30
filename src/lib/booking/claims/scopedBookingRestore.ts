import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {readScopedCanonicalBookingInterval} from '@/lib/booking/arrivalDuration';
import {assertEmployeeIntervalAvailable} from '@/lib/scheduleIntegrity';
import {cutScopedClaimsModeConfigured,resolveCutScopedClaimModeInTx,assertExactScopedBookingClaimsInTx} from './cutScopedClaimsPolicy';
import {bindBookingSlotClaimTx} from './BookingSlotClaimSqlStore';
import {absoluteSlotStartsForInterval} from './slotClaimMath';
import {txClaimBookingInterval} from './slotClaimOps';

const deny=()=>Error('SCOPED_BOOKING_RESTORE_UNPROVEN');
type RestoreResult={handled:false}|{handled:true;restored:boolean;empId:number;branchId:number;businessDate:string};
/** Scoped restore never reuses a stale cancellation receipt or guesses a historical interval. */
export async function restoreScopedBookingInTx(tx:Transaction,input:{bookingId:number;tenantId:string;branchId:number},env:NodeJS.ProcessEnv=process.env):Promise<RestoreResult>{
 if(!cutScopedClaimsModeConfigured(env))return {handled:false};
 if(!Number.isSafeInteger(input.bookingId)||input.bookingId<=0)throw deny();
 const result=await tx.request().input('id',sql.Int,input.bookingId).query<{
   BranchID:number;AssignedEmpID:number;ClientID:number;TenantId:string;Status:string;ConvertedInvID:number|null;ConvertedInvType:string|null;
   QueueTicketID:number|null;BookingDate:Date;StartTime:Date;EndTime:Date;PublicWorkDate:Date;PublicDayOffset:number;AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;BusinessDate:string;Now:Date;
 }>(`SELECT b.BranchID,b.AssignedEmpID,b.ClientID,c.TenantId,b.Status,b.ConvertedInvID,b.ConvertedInvType,b.QueueTicketID,
   b.BookingDate,b.StartTime,b.EndTime,b.PublicWorkDate,b.PublicDayOffset,b.AbsoluteStartUtc,b.AbsoluteEndUtc,
   CONVERT(char(10),b.PublicWorkDate,23) BusinessDate,SYSUTCDATETIME() [Now]
   FROM dbo.Bookings b WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=b.ClientID WHERE b.BookingID=@id`);
 const row=result.recordset[0];if(result.recordset.length!==1||!row)throw deny();
 const binding={tenantId:input.tenantId,branchId:row.BranchID,empId:row.AssignedEmpID};
 if(await resolveCutScopedClaimModeInTx(tx,binding,env)!=='cut_enforce')return {handled:false};
 if(row.BranchID!==input.branchId||String(row.TenantId).toLowerCase()!==input.tenantId.toLowerCase()||
   row.ConvertedInvID!==null||row.ConvertedInvType!==null||row.QueueTicketID!==null)throw deny();
 const canonical=readScopedCanonicalBookingInterval(row);
 if(!canonical||canonical.durationMinutes>1440||canonical.startMs<=new Date(row.Now).getTime())throw deny();
 const startAt=new Date(canonical.startMs),endAt=new Date(canonical.endMs),businessDate=row.BusinessDate;
 const status=String(row.Status).toLowerCase();
 const claimBinding={...binding,bookingId:input.bookingId,startAt,endAt};
 const response={handled:true as const,empId:row.AssignedEmpID,branchId:row.BranchID,businessDate};
 if(status==='confirmed'){
   await assertExactScopedBookingClaimsInTx(tx,claimBinding);
   return {...response,restored:false};
 }
 if(!['cancelled','canceled'].includes(status))throw deny();
 const deps=await tx.request().input('id',sql.Int,input.bookingId).query<{Blocked:number}>(`
   SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.QueueTickets WITH(HOLDLOCK) WHERE BookingID=@id AND Status NOT IN(N'cancelled',N'skipped',N'done',N'no_show'))
    OR EXISTS(SELECT 1 FROM dbo.TblBookingCashierHandoff WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'loaded',N'charged'))
    OR EXISTS(SELECT 1 FROM dbo.TblBookingAddonTransferRequest WITH(HOLDLOCK) WHERE BookingID=@id AND Status IN(N'pending',N'assigned'))
    OR EXISTS(SELECT 1 FROM dbo.BookingOfferRedemption WITH(HOLDLOCK) WHERE BookingID=@id)
    THEN 1 ELSE 0 END Blocked`);
 if(deps.recordset.length!==1||deps.recordset[0]?.Blocked!==0)throw deny();
 const services=await tx.request().input('id',sql.Int,input.bookingId).query<{EmpID:number|null;Qty:number;DurationMinutes:number|null}>(`
   SELECT EmpID,Qty,DurationMinutes FROM dbo.BookingServices WITH(HOLDLOCK) WHERE BookingID=@id`);
 if(!services.recordset.length||services.recordset.some(s=>(s.EmpID!==null&&s.EmpID!==row.AssignedEmpID)||!Number.isSafeInteger(s.Qty)||s.Qty<1||!Number.isSafeInteger(s.DurationMinutes)||Number(s.DurationMinutes)<1)||
   services.recordset.reduce((sum,s)=>sum+s.Qty*Number(s.DurationMinutes),0)!==canonical.durationMinutes)throw deny();
 const claims=bindBookingSlotClaimTx(tx),slots=absoluteSlotStartsForInterval({startAt,endAt});
 if(!slots.length||slots.length>289||(await claims.listByBookingId(input.bookingId)).length)throw deny();
 const existing=await claims.listByEmpSlots({empId:row.AssignedEmpID,slotStartsUtcMs:slots}),nowMs=new Date(row.Now).getTime();
 if(existing.some(c=>c.claimType!=='HOLD'||c.expiresAtUtcMs===null||c.expiresAtUtcMs>nowMs))throw deny();
 await assertEmployeeIntervalAvailable({empId:row.AssignedEmpID,branchId:row.BranchID,operationalDate:businessDate,startAt,endAt,excludeBookingId:input.bookingId,transaction:tx,installedSchemaOnly:true});
 await claims.deleteExpiredHoldsForSlots({empId:row.AssignedEmpID,slotStartsUtcMs:slots,nowMs});
 await txClaimBookingInterval(claims,claimBinding);
 const updated=await tx.request().input('id',sql.Int,input.bookingId).input('old',sql.NVarChar(30),row.Status).query(`
   UPDATE dbo.Bookings SET Status=N'confirmed',CancelledAt=NULL,CancelReason=NULL,UpdatedAt=GETDATE()
   WHERE BookingID=@id AND Status=@old AND ConvertedInvID IS NULL AND ConvertedInvType IS NULL AND QueueTicketID IS NULL;
   SELECT @@ROWCOUNT n;`);
 if(Number(updated.recordset[0]?.n)!==1)throw deny();
 await assertExactScopedBookingClaimsInTx(tx,claimBinding);
 // Historical public cancellation receipt/events stay immutable.
 return {...response,restored:true};
}
