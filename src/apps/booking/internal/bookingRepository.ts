import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';

export type BookingRecord = {
  bookingId: number;
  bookingCode: string | null;
  clientId: number | null;
  assignedEmpId: number | null;
  branchId: number;
  bookingDate: string;
  status: string;
  convertedInvId: number | null;
  convertedInvType: string | null;
};

export type BookingServiceLine = {
  proId: number;
  empId: number | null;
  price: number;
  qty: number;
  reservationDate: string;
};

export function sqlDateToYmd(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getUTCFullYear();
    const month = String(value.getUTCMonth() + 1).padStart(2, '0');
    const day = String(value.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  return match ? match[1] : String(value).slice(0, 10);
}

export async function loadBookingForConversion(
  tx: Transaction,
  bookingId: number,
): Promise<{ booking: BookingRecord; services: BookingServiceLine[] } | null> {
  const bkRes = await new sql.Request(tx)
    .input('id', sql.Int, bookingId)
    .query(`
      SELECT
        BookingID, BookingCode, ClientID, AssignedEmpID, BranchID,
        BookingDate, Status, ConvertedInvID, ConvertedInvType
      FROM [dbo].[Bookings] WITH (UPDLOCK, HOLDLOCK)
      WHERE BookingID = @id
    `);
  if (!bkRes.recordset.length) return null;

  const row = bkRes.recordset[0];
  const svcRes = await new sql.Request(tx)
    .input('id', sql.Int, bookingId)
    .query(`
      SELECT ProID, EmpID, Price, Qty
      FROM [dbo].[BookingServices]
      WHERE BookingID = @id
    `);

  return {
    booking: {
      bookingId: Number(row.BookingID),
      bookingCode: row.BookingCode != null ? String(row.BookingCode) : null,
      clientId: row.ClientID != null ? Number(row.ClientID) : null,
      assignedEmpId: row.AssignedEmpID != null ? Number(row.AssignedEmpID) : null,
      branchId: Number(row.BranchID),
      bookingDate: sqlDateToYmd(row.BookingDate),
      status: String(row.Status),
      convertedInvId: row.ConvertedInvID != null ? Number(row.ConvertedInvID) : null,
      convertedInvType: row.ConvertedInvType != null ? String(row.ConvertedInvType) : null,
    },
    services: svcRes.recordset.map((svc: Record<string, unknown>) => ({
      proId: Number(svc.ProID),
      empId: svc.EmpID != null ? Number(svc.EmpID) : null,
      price: Number(svc.Price ?? 0),
      qty: Number(svc.Qty ?? 1),
      reservationDate: sqlDateToYmd(row.BookingDate),
    })),
  };
}

export async function markBookingConverted(
  tx: Transaction,
  input: {
    bookingId: number;
    legacyInvId: number;
    legacyInvType: string;
  },
): Promise<void> {
  const {cutScopedClaimsModeConfigured,resolveCutScopedClaimModeInTx,assertExactScopedBookingClaimsInTx}=await import('@/lib/booking/claims/cutScopedClaimsPolicy');
  if(cutScopedClaimsModeConfigured()){
    const src=await tx.request().input('id',sql.Int,input.bookingId).query<{
      BranchID:number;AssignedEmpID:number;ClientID:number;Status:string;ConvertedInvID:number|null;ConvertedInvType:string|null;QueueTicketID:number|null;AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;TenantId:string;
    }>(`SELECT b.BranchID,b.AssignedEmpID,b.ClientID,b.Status,b.ConvertedInvID,b.ConvertedInvType,b.QueueTicketID,b.AbsoluteStartUtc,b.AbsoluteEndUtc,c.TenantId
      FROM dbo.Bookings b WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=b.ClientID WHERE b.BookingID=@id`);
    const row=src.recordset[0],deny=()=>Error('SCOPED_CLAIMS_UNPROVEN');
    if(src.recordset.length!==1||!row)throw deny();
    const binding={tenantId:row.TenantId,branchId:row.BranchID,empId:row.AssignedEmpID};
    if(await resolveCutScopedClaimModeInTx(tx,binding)==='cut_enforce'){
      if(!Number.isSafeInteger(input.legacyInvId)||input.legacyInvId<=0||!input.legacyInvType||input.legacyInvType.length>20||
        !row.AbsoluteStartUtc||!row.AbsoluteEndUtc)throw deny();
      const link=await tx.request().input('inv',sql.Int,input.legacyInvId).input('type',sql.NVarChar(20),input.legacyInvType)
        .query<{invType:string;BranchID:number;ClientID:number}>(`
        SELECT invType,BranchID,ClientID FROM dbo.TblinvServHead WITH(UPDLOCK,HOLDLOCK) WHERE invID=@inv AND invType=@type`);
      if(link.recordset.length!==1||link.recordset[0].invType!==input.legacyInvType||link.recordset[0].BranchID!==row.BranchID||link.recordset[0].ClientID!==row.ClientID)throw deny();
      const {bindBookingSlotClaimTx}=await import('@/lib/booking/claims/BookingSlotClaimSqlStore');
      const claims=bindBookingSlotClaimTx(tx),n=(await claims.listByBookingId(input.bookingId)).length;
      if(row.ConvertedInvID!==null||row.ConvertedInvType!==null){
        if(row.ConvertedInvID===input.legacyInvId&&row.ConvertedInvType===input.legacyInvType&&row.Status==='completed'&&n===0)return;
        throw deny();
      }
      const queue=await tx.request().input('id',sql.Int,input.bookingId).query<{QueueTicketID:number;BranchID:number;EmpID:number;ClientID:number;Status:string;ServiceStartedAt:Date;ServiceEndedAt:Date|null;DurationMinutes:number}>(`
        SELECT QueueTicketID,BranchID,EmpID,ClientID,Status,ServiceStartedAt,ServiceEndedAt,DurationMinutes
        FROM dbo.QueueTickets WITH(UPDLOCK,HOLDLOCK) WHERE BookingID=@id AND Status NOT IN(N'cancelled',N'skipped',N'no_show')`);
      const q=queue.recordset[0];
      if(row.QueueTicketID!==null||queue.recordset.length){
        if(queue.recordset.length!==1||!q||row.QueueTicketID!==q.QueueTicketID||q.BranchID!==row.BranchID||q.EmpID!==row.AssignedEmpID||
          q.ClientID!==row.ClientID||!Number.isSafeInteger(q.DurationMinutes)||q.DurationMinutes<1||
          !['in_service','done'].includes(q.Status)||!q.ServiceStartedAt||
          (q.Status==='done'&&(!q.ServiceEndedAt||new Date(q.ServiceEndedAt)<new Date(q.ServiceStartedAt))))throw deny();
      }
      if(row.Status==='completed'){
        if(!q||q.Status!=='done'||n!==0)throw deny();
      }else{
        if(!['confirmed','pending','rescheduled','arrived','queued','in_service'].includes(String(row.Status).toLowerCase()))throw deny();
        await assertExactScopedBookingClaimsInTx(tx,{...binding,bookingId:input.bookingId,startAt:new Date(row.AbsoluteStartUtc),endAt:new Date(row.AbsoluteEndUtc)});
      }
      const updated=await tx.request().input('id',sql.Int,input.bookingId).input('inv',sql.Int,input.legacyInvId)
        .input('type',sql.NVarChar(20),input.legacyInvType).input('status',sql.NVarChar(30),row.Status).query(`
        UPDATE dbo.Bookings SET Status=N'completed',ConvertedInvID=@inv,ConvertedInvType=@type,UpdatedAt=GETDATE()
        WHERE BookingID=@id AND Status=@status AND ConvertedInvID IS NULL AND ConvertedInvType IS NULL;
        SELECT @@ROWCOUNT n;`);
      if(Number(updated.recordset[0]?.n)!==1||await claims.deleteByBookingId(input.bookingId)!==n)throw deny();
      return;
    }
  }
  await new sql.Request(tx)
    .input('id', sql.Int, input.bookingId)
    .input('convInvID', sql.Int, input.legacyInvId)
    .input('convInvType', sql.NVarChar, input.legacyInvType)
    .query(`
      UPDATE [dbo].[Bookings]
      SET Status = N'completed',
          ConvertedInvID = @convInvID,
          ConvertedInvType = @convInvType,
          UpdatedAt = GETDATE()
      WHERE BookingID = @id
    `);
}
