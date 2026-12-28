/**
 * Server-only, preparatory source-evidence binder. Not wired to any route, not
 * a complete move guard, and never writes. The caller must retain the same
 * SERIALIZABLE transaction for any eventual scheduling/financial proof/commit.
 * Even a non-null result is deliberately NOT evidence of move eligibility.
 */
import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { getCutClubSession } from '@/lib/cut-club/memberOtp';
import { normalizePublicBookingCode, PublicBookingReadError } from '@/lib/booking/publicBookingReader';

type BookingRow = {
  BookingID: number;
  BookingCode: string;
  ClientID: number;
  BranchID: number;
  BranchCode: string;
  AssignedEmpID: number;
  Status: string;
  AbsoluteStartUtc: Date | null;
  AbsoluteEndUtc: Date | null;
  PublicWorkDate: Date | null;
  PublicDayOffset: number | null;
  ConvertedInvID: number | null;
  ConvertedInvType: string | null;
  QueueTicketID: number | null;
  UpdatedAt: Date | null;
};
type ServiceRow = {
  BookingServiceID: number;
  ProID: number;
  EmpID: number | null;
  Qty: number;
  Price: number;
  DurationMinutes: number | null;
};

const positiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
function epoch(value: Date | null): number | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.getTime() : null;
}

export async function readMemberRescheduleLockedSource(
  tx: Transaction, sessionToken: unknown, rawCode: unknown,
) {
  if (!tx || typeof rawCode !== 'string') return null;
  let code: string;
  try { code = normalizePublicBookingCode(rawCode); }
  catch (error) {
    if (error instanceof PublicBookingReadError) return null;
    throw error;
  }

  // SQL Server isolation level 4 is SERIALIZABLE. Check the current session
  // (visible to its own login), not a pool-side setting or a caller assertion.
  const mode = await new sql.Request(tx).query<{ TxCount: number; IsolationLevel: number }>(`
    SELECT @@TRANCOUNT AS TxCount, transaction_isolation_level AS IsolationLevel
    FROM sys.dm_exec_sessions WHERE session_id = @@SPID
  `);
  if (mode.recordset.length !== 1 || mode.recordset[0].TxCount < 1 ||
      mode.recordset[0].IsolationLevel !== 4) return null;

  // Existing member session validation is transaction-aware and does not renew
  // or auto-link when a transaction is supplied. No browser owner selector.
  const member = await getCutClubSession(sessionToken, tx);
  if (!member || member.linkStatus !== 'ACTIVE' || !positiveInt(member.legacyClientId)) return null;

  const head = await new sql.Request(tx)
    .input('code', sql.NVarChar(32), code)
    .input('clientId', sql.Int, member.legacyClientId)
    .input('tenantId', sql.UniqueIdentifier, member.tenantId)
    .query<BookingRow>(`
      SELECT TOP (2)
        b.BookingID,b.BookingCode,b.ClientID,b.BranchID,br.BranchCode,b.AssignedEmpID,
        b.Status,b.AbsoluteStartUtc,b.AbsoluteEndUtc,b.PublicWorkDate,b.PublicDayOffset,
        b.ConvertedInvID,b.ConvertedInvType,b.QueueTicketID,b.UpdatedAt
      FROM dbo.Bookings AS b WITH (UPDLOCK,HOLDLOCK)
      INNER JOIN dbo.TblClient AS c WITH (HOLDLOCK)
        ON c.ClientID=b.ClientID AND c.TenantId=@tenantId
      INNER JOIN dbo.Location AS l WITH (HOLDLOCK)
        ON l.LegacyBranchId=b.BranchID AND l.TenantId=@tenantId AND l.Status=N'active'
      INNER JOIN dbo.TblBranch AS br WITH (HOLDLOCK) ON br.BranchID=b.BranchID
      WHERE b.BookingCode=@code AND b.ClientID=@clientId
      ORDER BY b.BookingID
    `);
  if (head.recordset.length !== 1) return null;
  const b = head.recordset[0];
  if (!positiveInt(b.BookingID) || b.ClientID !== member.legacyClientId ||
      !positiveInt(b.BranchID) || !positiveInt(b.AssignedEmpID) ||
      typeof b.BranchCode !== 'string' || !b.BranchCode.trim() ||
      b.BookingCode.toUpperCase() !== code) return null;

  const services = await new sql.Request(tx).input('bookingId', sql.Int, b.BookingID)
    .query<ServiceRow>(`
      SELECT BookingServiceID,ProID,EmpID,Qty,Price,DurationMinutes
      FROM dbo.BookingServices WITH (UPDLOCK,HOLDLOCK)
      WHERE BookingID=@bookingId
      ORDER BY BookingServiceID
    `);
  if (!services.recordset.length || services.recordset.some(r =>
    !positiveInt(r.BookingServiceID) || !positiveInt(r.ProID) ||
    (r.EmpID != null && !positiveInt(r.EmpID)) ||
    !Number.isFinite(r.Qty) || r.Qty <= 0 || !Number.isFinite(r.Price) || r.Price < 0 ||
    (r.DurationMinutes != null && !positiveInt(r.DurationMinutes))
  )) return null;

  const startMs = epoch(b.AbsoluteStartUtc);
  const endMs = epoch(b.AbsoluteEndUtc);
  const dateMs = epoch(b.PublicWorkDate);

  return {
    owner: {
      tenantId: member.tenantId.toLowerCase(), accountId: member.accountId.toLowerCase(),
      clientId: member.legacyClientId, active: true as const,
    },
    // Private server evidence; do not return these internal IDs to customers.
    booking: {
      bookingId: b.BookingID, bookingCode: code, branchId: b.BranchID, branchCode: b.BranchCode,
      employeeId: b.AssignedEmpID, status: b.Status, startMs, endMs,
      workDate: dateMs == null ? null : new Date(dateMs).toISOString().slice(0, 10),
      dayOffset: b.PublicDayOffset,updatedAtMs:epoch(b.UpdatedAt),
    },
    serviceRows: services.recordset.map(r => ({
      lineId: r.BookingServiceID, serviceId: r.ProID, employeeId: r.EmpID,
      quantity: r.Qty, price: r.Price, durationMinutes: r.DurationMinutes,
    })),
    // Only negative evidence is conclusive here. A null invoice link or queue
    // ticket alone does not prove absence of deposits, consumed rewards, held
    // vouchers, packages, or separately assigned reservations.
    financialEligibility: b.ConvertedInvID != null || b.ConvertedInvType != null
      ? ('blocked' as const) : ('unknown' as const),
    linkedReservations: b.QueueTicketID != null ? ('blocked' as const) : ('unknown' as const),
    writeEligibility: 'UNPROVEN' as const,
  };
}
