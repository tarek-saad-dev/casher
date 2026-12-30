import 'server-only';
import {getPool,sql} from '@/lib/db';
type OperationalStatus='confirmed'|'arrived'|'queued'|'in_service'|'completed'|'no_show';
/** The explicit restore flow is separate. A stale ordinary transition must not restore cancellation. */
export async function compareAndSetStaffBookingStatus(input:{bookingId:number;branchId:number;expectedStatus:string;nextStatus:OperationalStatus}):Promise<boolean>{
  const {cutScopedClaimsModeConfigured,resolveCutScopedClaimModeInTx}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
  const db=await getPool();
  if(cutScopedClaimsModeConfigured()){
    const tx=new sql.Transaction(db);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      const row=await tx.request().input('id',sql.Int,input.bookingId).input('branch',sql.Int,input.branchId)
        .query<{AssignedEmpID:number}>('SELECT AssignedEmpID FROM dbo.Bookings WITH(UPDLOCK,HOLDLOCK) WHERE BookingID=@id AND BranchID=@branch');
      if(row.recordset.length!==1||
         await resolveCutScopedClaimModeInTx(tx,{tenantId:null,branchId:input.branchId,empId:Number(row.recordset[0]?.AssignedEmpID)})==='cut_enforce'){
        await tx.rollback();return false;
      }
      const result=await tx.request().input('id',sql.Int,input.bookingId).input('branch',sql.Int,input.branchId)
        .input('expected',sql.NVarChar(24),input.expectedStatus).input('next',sql.NVarChar(24),input.nextStatus)
        .query("UPDATE dbo.Bookings SET Status=@next,UpdatedAt=GETDATE() WHERE BookingID=@id AND BranchID=@branch AND Status=@expected AND LOWER(Status) NOT IN(N'cancelled',N'canceled')");
      await tx.commit();return (result.rowsAffected[0]??0)===1;
    }catch{try{await tx.rollback();}catch{}return false;}
  }
  const result=await db.request()
    .input('id',sql.Int,input.bookingId).input('branch',sql.Int,input.branchId).input('expected',sql.NVarChar(24),input.expectedStatus)
    .input('next',sql.NVarChar(24),input.nextStatus)
    .query(`UPDATE dbo.Bookings SET Status=@next,UpdatedAt=GETDATE() WHERE BookingID=@id AND BranchID=@branch AND Status=@expected AND LOWER(Status) NOT IN(N'cancelled',N'canceled')`);
  return (result.rowsAffected[0]??0)===1;
}
