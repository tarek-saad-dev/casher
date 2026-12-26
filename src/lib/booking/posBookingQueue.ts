import 'server-only';
import { getPool, sql } from '@/lib/db';
import { ensureBookingCashierHandoffTable, serializeHandoffPayload } from '@/lib/booking/cashierHandoff';
import {
  QUEUE_OPEN_STATUSES,
  bookingStartMinutes,
  cairoDateIso,
  cairoWallClockMinutes,
  handoffServicesFromBooking,
  inQueueWindow,
  isPackageBookingNote,
  isQueueOpenStatus,
  preferredPaymentMethod,
  queueTiming,
  sortQueue,
  sqlDateIso,
  sqlTimeHHMM,
  type PosBookingQueueItem,
} from '@/lib/booking/posBookingQueueShared';
import type { Customer } from '@/lib/types';

const LOCK_TTL_MS = 5 * 60 * 1000;
const OPEN_STATUS_SQL = QUEUE_OPEN_STATUSES.map((s) => `N'${s}'`).join(',');

async function pendingTransferBookingIds(bookingIds: number[]): Promise<Set<number>> {
  const out = new Set<number>();
  if (!bookingIds.length) return out;
  const pool = await getPool();
  const req = pool.request();
  const names = bookingIds.map((id, i) => {
    req.input(`b${i}`, sql.Int, id);
    return `@b${i}`;
  });
  const res = await req.query(
    "IF OBJECT_ID(N'dbo.TblBookingAddonTransferRequest',N'U') IS NOT NULL " +
    `SELECT DISTINCT BookingID FROM dbo.TblBookingAddonTransferRequest WHERE Status=N'pending' AND BookingID IN (${names.join(',')})`,
  );
  for (const row of (res.recordset ?? []) as Array<{ BookingID: number }>) out.add(Number(row.BookingID));
  return out;
}

/** Bookings of this branch around now that have no sale yet. Read only. */
export async function listBookingQueueForBranch(input: {
  branchId: number;
  tenantId: string;
  viewerUserId: number;
  now?: Date;
}): Promise<PosBookingQueueItem[]> {
  await ensureBookingCashierHandoffTable();
  const now = input.now ?? new Date();
  const nowMinutes = cairoWallClockMinutes(now);
  const pool = await getPool();
  const res = await pool
    .request()
    .input('branchId', sql.Int, input.branchId)
    .input('tenantId', sql.NVarChar(100), input.tenantId)
    .input('d0', sql.Date, cairoDateIso(now, -1))
    .input('d2', sql.Date, cairoDateIso(now, 1))
    .query(`
      SELECT
        b.BookingID, b.BookingDate, b.StartTime, b.EndTime, b.Status, b.Notes,
        b.ClientID, b.AssignedEmpID,
        c.[Name] AS ClientName,
        CASE WHEN NULLIF(LTRIM(RTRIM(c.ReferralCode)), N'') IS NULL THEN 0 ELSE 1 END AS HasReferralCode,
        e.EmpName,
        svc.ServiceNames, svc.ServiceCount, svc.BookedTotal,
        hv.HeldVoucherCount, hv.HeldVoucherLabel,
        hx.HandoffID, hx.LockedByUserID, hx.LockedAt
      FROM dbo.Bookings b
      LEFT JOIN dbo.TblEmp e ON e.EmpID = b.AssignedEmpID AND e.TenantId = @tenantId
      LEFT JOIN dbo.TblClient c ON c.ClientID = b.ClientID
        AND c.TenantId = TRY_CONVERT(UNIQUEIDENTIFIER, @tenantId)
      OUTER APPLY (
        SELECT STRING_AGG(ISNULL(p.ProName, N'خدمة'), N'|') AS ServiceNames,
               SUM(CAST(ISNULL(bs.Qty, 1) AS DECIMAL(10,2))) AS ServiceCount,
               SUM(ISNULL(bs.Price, 0) * ISNULL(bs.Qty, 1)) AS BookedTotal
        FROM dbo.BookingServices bs
        LEFT JOIN dbo.TblPro p ON p.ProID = bs.ProID
        WHERE bs.BookingID = b.BookingID
      ) svc
      OUTER APPLY (
        SELECT COUNT(*) AS HeldVoucherCount, MIN(s.NameAr) AS HeldVoucherLabel
        FROM dbo.TblClientInventory i
        LEFT JOIN dbo.TblLoyaltyStoreItem s ON s.ItemID = i.ItemID
        WHERE i.UsedBookingID = b.BookingID AND i.ClientID = b.ClientID
          AND i.Status = 'ACTIVE' AND i.UsedInvID IS NULL
      ) hv
      OUTER APPLY (
        SELECT TOP 1 h.HandoffID, h.LockedByUserID, h.LockedAt
        FROM dbo.TblBookingCashierHandoff h
        WHERE h.BookingID = b.BookingID AND h.Status IN (N'pending', N'loaded')
        ORDER BY h.HandoffID DESC
      ) hx
      WHERE b.BranchID = @branchId
        AND b.BookingDate BETWEEN @d0 AND @d2
        AND b.ConvertedInvID IS NULL
        AND ISNULL(NULLIF(LOWER(LTRIM(RTRIM(b.Status))), N''), N'pending') IN (${OPEN_STATUS_SQL})
        AND (b.AssignedEmpID IS NULL OR e.EmpID IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM dbo.TblBookingCashierHandoff hc
          WHERE hc.BookingID = b.BookingID AND hc.Status = N'charged'
        )
        AND NOT EXISTS (
          -- Charged by hand at the POS without the booking link: never offer it again.
          SELECT 1 FROM dbo.TblinvServHead ih
          WHERE b.ClientID IS NOT NULL AND ih.ClientID = b.ClientID AND ih.invType = N'مبيعات'
            AND ih.invDate >= b.BookingDate AND ih.invDate <= DATEADD(DAY, 1, b.BookingDate)
        )
    `);

  type Row = {
    BookingID: number; BookingDate: unknown; StartTime: unknown; EndTime: unknown; Status: string | null; Notes: string | null;
    ClientID: number | null; AssignedEmpID: number | null; ClientName: string | null; HasReferralCode: number;
    EmpName: string | null; ServiceNames: string | null; ServiceCount: number | null; BookedTotal: number | null;
    HeldVoucherCount: number | null; HeldVoucherLabel: string | null; HandoffID: number | null; LockedByUserID: number | null; LockedAt: Date | null;
  };
  const rows = (res.recordset ?? []) as Row[];
  const transfers = await pendingTransferBookingIds(rows.map((r) => Number(r.BookingID)));
  const items: PosBookingQueueItem[] = [];
  for (const row of rows) {
    if (!isQueueOpenStatus(row.Status)) continue;
    const date = sqlDateIso(row.BookingDate);
    const startTime = sqlTimeHHMM(row.StartTime);
    const start = bookingStartMinutes(date, startTime);
    if (start == null) continue;
    const minutesFromNow = start - nowMinutes;
    if (!inQueueWindow(minutesFromNow)) continue;
    const services = String(row.ServiceNames ?? '').split('|').map((s) => s.trim()).filter(Boolean);
    const lockedAtMs = row.LockedAt ? new Date(row.LockedAt).getTime() : 0;
    const lockedByOther = lockedAtMs > 0 && Date.now() - lockedAtMs < LOCK_TTL_MS &&
      row.LockedByUserID != null && row.LockedByUserID !== input.viewerUserId;
    const blockedReason: PosBookingQueueItem['blockedReason'] =
      row.ClientID == null ? 'no_client'
        : row.AssignedEmpID == null ? 'no_barber'
          : services.length === 0 ? 'no_services'
            : transfers.has(Number(row.BookingID)) ? 'pending_transfer'
              : isPackageBookingNote(row.Notes) ? 'package'
                : null;
    items.push({
      bookingId: Number(row.BookingID),
      date,
      startTime,
      endTime: sqlTimeHHMM(row.EndTime),
      minutesFromNow,
      timing: queueTiming(minutesFromNow),
      status: String(row.Status ?? 'pending').toLowerCase(),
      clientId: row.ClientID != null ? Number(row.ClientID) : null,
      clientName: String(row.ClientName ?? '').trim() || 'عميل',
      empId: row.AssignedEmpID != null ? Number(row.AssignedEmpID) : null,
      empName: String(row.EmpName ?? '').trim() || 'بدون حلاق',
      services,
      serviceCount: Math.round(Number(row.ServiceCount) || 0),
      bookedTotal: Math.round((Number(row.BookedTotal) || 0) * 100) / 100,
      heldVoucherCount: Number(row.HeldVoucherCount) || 0,
      heldVoucherLabel: row.HeldVoucherLabel ? String(row.HeldVoucherLabel).trim().slice(0, 60) || null : null,
      hasReferralCode: Number(row.HasReferralCode) === 1,
      handoffId: row.HandoffID != null ? Number(row.HandoffID) : null,
      lockedByOther,
      blockedReason,
    });
  }
  return sortQueue(items);
}

export type OpenBookingResult =
  | { ok: true; handoffId: number; created: boolean }
  | { ok: false; error: 'not_found' | 'not_open' | 'already_charged' | 'paid_already' | 'package' | 'no_client' | 'no_barber' | 'no_services' | 'pending_transfer' };

/**
 * Get the booking's cashier handoff, making one with every booked service when
 * the barber didn't send it. Writes only dbo.TblBookingCashierHandoff (a pending
 * row); the sale, prices and payments stay on the existing POS path.
 */
export async function ensureCashierHandoffForBooking(input: {
  bookingId: number;
  branchId: number;
  tenantId: string;
}): Promise<OpenBookingResult> {
  await ensureBookingCashierHandoffTable();
  const pool = await getPool();
  const bookingRes = await pool
    .request()
    .input('bookingId', sql.Int, input.bookingId)
    .input('branchId', sql.Int, input.branchId)
    .input('tenantId', sql.NVarChar(100), input.tenantId)
    .query(`
      SELECT b.BookingID, b.BranchID, b.ClientID, b.AssignedEmpID, b.Status, b.ConvertedInvID, b.Notes,
             e.EmpID AS TenantEmpID, c.ClientID AS TenantClientID,
             CASE WHEN EXISTS (
               SELECT 1 FROM dbo.TblinvServHead ih
               WHERE b.ClientID IS NOT NULL AND ih.ClientID = b.ClientID AND ih.invType = N'مبيعات'
                 AND ih.invDate >= b.BookingDate AND ih.invDate <= DATEADD(DAY, 1, b.BookingDate)
             ) THEN 1 ELSE 0 END AS PaidSameDay
      FROM dbo.Bookings b
      LEFT JOIN dbo.TblEmp e ON e.EmpID = b.AssignedEmpID AND e.TenantId = @tenantId
      LEFT JOIN dbo.TblClient c ON c.ClientID = b.ClientID
        AND c.TenantId = TRY_CONVERT(UNIQUEIDENTIFIER, @tenantId)
      WHERE b.BookingID = @bookingId AND b.BranchID = @branchId
    `);
  const booking = bookingRes.recordset[0] as
    | { BookingID: number; BranchID: number; ClientID: number | null; AssignedEmpID: number | null;
        Status: string | null; ConvertedInvID: number | null; Notes: string | null;
        TenantEmpID: number | null; TenantClientID: number | null; PaidSameDay: number }
    | undefined;
  if (!booking) return { ok: false, error: 'not_found' };
  if (booking.ConvertedInvID != null) return { ok: false, error: 'already_charged' };
  if (!isQueueOpenStatus(booking.Status)) return { ok: false, error: 'not_open' };
  if (booking.ClientID == null || booking.TenantClientID == null) return { ok: false, error: 'no_client' };
  if (booking.AssignedEmpID == null || booking.TenantEmpID == null) return { ok: false, error: 'no_barber' };
  if (isPackageBookingNote(booking.Notes)) return { ok: false, error: 'package' };

  const handoffs = await pool
    .request()
    .input('bookingId', sql.Int, input.bookingId)
    .query(`
      SELECT HandoffID, Status FROM dbo.TblBookingCashierHandoff
      WHERE BookingID = @bookingId AND Status IN (N'pending', N'loaded', N'charged')
      ORDER BY HandoffID DESC
    `);
  const existing = handoffs.recordset as Array<{ HandoffID: number; Status: string }>;
  if (existing.some((h) => h.Status === 'charged')) return { ok: false, error: 'already_charged' };
  if (Number(booking.PaidSameDay) === 1) return { ok: false, error: 'paid_already' };

  const transfers = await pendingTransferBookingIds([input.bookingId]);
  if (transfers.has(input.bookingId)) return { ok: false, error: 'pending_transfer' };

  // A barber who sent the booking already chose its lines: keep that handoff.
  const active = existing.find((h) => h.Status === 'pending' || h.Status === 'loaded');
  if (active) return { ok: true, handoffId: Number(active.HandoffID), created: false };

  const reserved = await pool
    .request()
    .input('bookingId', sql.Int, input.bookingId)
    .query('SELECT ProID, Qty FROM dbo.BookingServices WHERE BookingID = @bookingId ORDER BY BookingServiceID');
  const services = handoffServicesFromBooking(reserved.recordset as Array<{ ProID: number | null; Qty: number | null }>);
  if (!services || services.length === 0) return { ok: false, error: 'no_services' };

  try {
    const inserted = await pool
      .request()
      .input('bookingId', sql.Int, input.bookingId)
      .input('branchId', sql.Int, booking.BranchID)
      .input('empId', sql.Int, booking.AssignedEmpID)
      .input('tenantId', sql.NVarChar(100), input.tenantId)
      .input('payload', sql.NVarChar(sql.MAX), serializeHandoffPayload({ services }))
      .query(`
        INSERT INTO dbo.TblBookingCashierHandoff (BookingID, BranchID, EmpID, TenantId, Status, PayloadJson)
        OUTPUT INSERTED.HandoffID
        VALUES (@bookingId, @branchId, @empId, @tenantId, N'pending', @payload)
      `);
    return { ok: true, handoffId: Number(inserted.recordset[0]?.HandoffID), created: true };
  } catch (err) {
    // Two cashiers tapped the same booking: the unique active-booking index keeps one row.
    const num = (err as { number?: number; originalError?: { info?: { number?: number } } })?.number ??
      (err as { originalError?: { info?: { number?: number } } })?.originalError?.info?.number;
    if (num !== 2601 && num !== 2627) throw err;
    const again = await pool
      .request()
      .input('bookingId', sql.Int, input.bookingId)
      .query(`SELECT TOP 1 HandoffID FROM dbo.TblBookingCashierHandoff
              WHERE BookingID = @bookingId AND Status IN (N'pending', N'loaded') ORDER BY HandoffID DESC`);
    const id = Number(again.recordset[0]?.HandoffID);
    if (!id) throw err;
    return { ok: true, handoffId: id, created: false };
  }
}

/** The full customer record and the payment method of their last paid visit. Read only. */
export async function readQueueClientExtras(input: { clientId: number; tenantId: string }): Promise<{
  customer: Customer | null;
  preferredPaymentMethodId: number | null;
}> {
  const pool = await getPool();
  const customerRes = await pool
    .request()
    .input('clientId', sql.Int, input.clientId)
    .input('tenantId', sql.NVarChar(100), input.tenantId)
    .query(`
      SELECT ClientID, [Name], Mobile, BirthDate, Address, RegisterDate, Notes,
             CameFrom, CameFromDetails, ReferralCode
      FROM dbo.TblClient
      WHERE ClientID = @clientId AND TenantId = TRY_CONVERT(UNIQUEIDENTIFIER, @tenantId)
    `);
  const c = customerRes.recordset[0] as Record<string, unknown> | undefined;
  if (!c) return { customer: null, preferredPaymentMethodId: null };
  const str = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
  const customer: Customer = {
    ClientID: Number(c.ClientID),
    Name: String(c.Name ?? 'عميل').trim() || 'عميل',
    Mobile: str(c.Mobile),
    BirthDate: str(c.BirthDate),
    Address: str(c.Address),
    RegisterDate: str(c.RegisterDate),
    Notes: str(c.Notes),
    CameFrom: str(c.CameFrom),
    CameFromDetails: str(c.CameFromDetails),
    ReferralCode: str(c.ReferralCode),
  };
  const lastRes = await pool
    .request()
    .input('clientId', sql.Int, input.clientId)
    .query(`
      SELECT TOP 5 h.PaymentMethodID, h.GrandTotal
      FROM dbo.TblinvServHead h
      WHERE h.ClientID = @clientId AND h.invType = N'مبيعات'
      ORDER BY h.invDate DESC, h.invTime DESC, h.invID DESC
    `);
  return {
    customer,
    preferredPaymentMethodId: preferredPaymentMethod(lastRes.recordset as Array<{ PaymentMethodID: number | null; GrandTotal: number | null }>),
  };
}
