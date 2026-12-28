import 'server-only';
import {getPool,sql} from '@/lib/db';
type OperationalStatus='confirmed'|'arrived'|'queued'|'in_service'|'completed'|'no_show';
/** The explicit restore flow is separate. A stale ordinary transition must not restore cancellation. */
export async function compareAndSetStaffBookingStatus(input:{bookingId:number;branchId:number;expectedStatus:string;nextStatus:OperationalStatus}):Promise<boolean>{
  const result=await (await getPool()).request()
    .input('id',sql.Int,input.bookingId).input('branch',sql.Int,input.branchId).input('expected',sql.NVarChar(24),input.expectedStatus)
    .input('next',sql.NVarChar(24),input.nextStatus)
    .query(`UPDATE dbo.Bookings SET Status=@next,UpdatedAt=GETDATE() WHERE BookingID=@id AND BranchID=@branch AND Status=@expected AND LOWER(Status) NOT IN(N'cancelled',N'canceled')`);
  return (result.rowsAffected[0]??0)===1;
}
