/**
 * Booking hints for the signed-in CUT CLUB member, read in one call when the
 * booking page opens:
 *  - lastVisit: the services, barber and branch of the member's last paid
 *    visit (sales invoice), so the page can offer "book the same again".
 *  - expiringVouchers: service vouchers that run out within 7 days and are not
 *    held by a live booking, so the page can remind the member to use them.
 * Read-only. Identity comes only from the opaque session; nothing the caller
 * sends chooses whose record is read. Switch: BOOKING_MEMBER_HINTS_ENABLED=false
 * turns it off (default on).
 */
import { getPool, sql } from '@/lib/db';
import { getCutClubSession } from '@/lib/cut-club/memberOtp';
import { companyInvoicePredicate } from '@/lib/reports/companyInvoiceScope';
import { LIVE_HOLD_SQL } from '@/lib/pricing/sources/cutClubVoucher';
import { listPublicDiscoverableBranches } from '@/lib/booking/publicBookingBranchContext';

export const LAST_VISIT_MAX_AGE_DAYS = 365;
export const VOUCHER_SOON_DAYS = 7;

export const memberBookingHintsEnabled = () =>
  String(process.env.BOOKING_MEMBER_HINTS_ENABLED ?? '').trim().toLowerCase() !== 'false';

export type MemberLastVisit = Readonly<{
  visitDate: string;
  branchCode: string | null;
  empId: number | null;
  serviceIds: readonly number[];
}>;
export type MemberExpiringVoucher = Readonly<{
  id: string; title: string; serviceId: number; expiresAt: string; daysLeft: number;
}>;
export type MemberBookingHints = Readonly<{
  lastVisit: MemberLastVisit | null;
  expiringVouchers: readonly MemberExpiringVoucher[];
  /** Coin tier multiplier the cashier applies on a paid visit (sp_Loyalty_EarnPointsFromSale). */
  coinMultiplier?: number;
}>;

type LineRow = { ProID: number | null; EmpID: number | null; EmpOk: number };

/** Pure: pick the barber who did most of the visit's service lines (first on a tie). */
export function lastVisitFromLines(
  head: { invDate: Date; BranchID: number | null },
  lines: readonly LineRow[],
  branchCodes: ReadonlyMap<number, string>,
): MemberLastVisit | null {
  const serviceIds: number[] = [];
  const empCount = new Map<number, number>();
  for (const l of lines) {
    const pro = Number(l.ProID);
    if (!Number.isSafeInteger(pro) || pro <= 0) continue;
    if (!serviceIds.includes(pro)) serviceIds.push(pro);
    const emp = Number(l.EmpID);
    if (l.EmpOk === 1 && Number.isSafeInteger(emp) && emp > 0) empCount.set(emp, (empCount.get(emp) ?? 0) + 1);
  }
  if (serviceIds.length === 0) return null;
  let empId: number | null = null; let best = 0;
  for (const [emp, n] of empCount) if (n > best) { best = n; empId = emp; }
  const d = head.invDate instanceof Date && Number.isFinite(head.invDate.getTime()) ? head.invDate : null;
  return {
    visitDate: d ? d.toISOString().slice(0, 10) : '',
    branchCode: head.BranchID != null ? branchCodes.get(Number(head.BranchID)) ?? null : null,
    empId,
    serviceIds: serviceIds.slice(0, 8),
  };
}

/** Pure: the tier multiplier as the cashier uses it (missing = 1), kept within 1..3. */
export function coinMultiplierFrom(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(3, Math.round(n * 100) / 100);
}

/** Pure: whole days left, rounded up, so "today" is 0 and tomorrow is 1. */
export function daysLeft(expiresAt: Date, now: Date): number {
  return Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000));
}

export async function loadMemberBookingHints(sessionToken: unknown, now = new Date()): Promise<MemberBookingHints | null> {
  const session = await getCutClubSession(sessionToken);
  if (!session) return null;
  if (session.linkStatus !== 'ACTIVE' || !session.legacyClientId) return { lastVisit: null, expiringVouchers: [] };
  const db = await getPool();
  const tenant = session.tenantId;
  const client = session.legacyClientId;

  const [head, vouchers, tier] = await Promise.all([
    db.request()
      .input('tenant', sql.UniqueIdentifier, tenant)
      .input('client', sql.Int, client)
      .input('since', sql.Int, LAST_VISIT_MAX_AGE_DAYS)
      .query<{ invID: number; invType: string; invDate: Date; BranchID: number | null }>(`
        SELECT TOP (1) h.invID, h.invType, h.invDate, h.BranchID
        FROM dbo.TblinvServHead h
        INNER JOIN dbo.TblClient c ON c.ClientID = h.ClientID AND c.TenantId = @tenant
        WHERE h.ClientID = @client AND h.invType = N'مبيعات'
          AND h.invDate >= DATEADD(DAY, -@since, CAST(GETDATE() AS date))
          AND ${companyInvoicePredicate('h')}
          AND EXISTS (SELECT 1 FROM dbo.TblinvServDetail d WHERE d.invID = h.invID AND d.invType = h.invType AND d.ProID IS NOT NULL)
        ORDER BY h.invDate DESC, h.invID DESC
      `),
    db.request()
      .input('tenant', sql.UniqueIdentifier, tenant)
      .input('client', sql.Int, client)
      .input('soon', sql.Int, VOUCHER_SOON_DAYS)
      .query<{ InventoryID: number; NameAr: string | null; ServiceID: number | null; ExpiresAt: Date }>(`
        SELECT TOP (5) i.InventoryID, s.NameAr, s.ServiceID, i.ExpiresAt
        FROM dbo.TblClientInventory i
        INNER JOIN dbo.TblClient c ON c.ClientID = i.ClientID AND c.TenantId = @tenant
        INNER JOIN dbo.TblLoyaltyStoreItem s ON s.ItemID = i.ItemID
        WHERE i.ClientID = @client AND i.Status = 'ACTIVE'
          AND i.ExpiresAt IS NOT NULL AND i.ExpiresAt > GETDATE()
          AND i.ExpiresAt <= DATEADD(DAY, @soon, GETDATE())
          AND (i.UsedBookingID IS NULL OR NOT ${LIVE_HOLD_SQL})
          AND s.ItemType IN ('FREE_SERVICE','DISCOUNT_PERCENT') AND s.ServiceID IS NOT NULL
        ORDER BY i.ExpiresAt ASC, i.InventoryID ASC
      `),
    db.request()
      .input('tenant', sql.UniqueIdentifier, tenant)
      .input('client', sql.Int, client)
      .query<{ PointsMultiplier: number | string | null }>(`
        SELECT TOP (1) t.PointsMultiplier
        FROM dbo.TblClientLoyalty cl
        INNER JOIN dbo.TblClient c ON c.ClientID = cl.ClientID AND c.TenantId = @tenant
        LEFT JOIN dbo.TblLoyaltyTier t ON t.TierID = cl.TierID
        WHERE cl.ClientID = @client
      `),
  ]);

  let lastVisit: MemberLastVisit | null = null;
  const h = head.recordset[0];
  if (h) {
    const [lines, branches] = await Promise.all([
      db.request()
        .input('tenant', sql.UniqueIdentifier, tenant)
        .input('inv', sql.Int, h.invID)
        .input('type', sql.NVarChar(20), h.invType)
        .query<LineRow>(`
          SELECT TOP (20) d.ProID, d.EmpID,
            CASE WHEN e.EmpID IS NOT NULL THEN 1 ELSE 0 END AS EmpOk
          FROM dbo.TblinvServDetail d
          LEFT JOIN dbo.TblEmp e ON e.EmpID = d.EmpID AND e.TenantId = @tenant
          WHERE d.invID = @inv AND d.invType = @type AND d.ProID IS NOT NULL
        `),
      listPublicDiscoverableBranches().catch((): Awaited<ReturnType<typeof listPublicDiscoverableBranches>> => []),
    ]);
    const codes = new Map<number, string>(branches.map((b: { branchId: number; branchCode: string }) => [b.branchId, b.branchCode] as const));
    lastVisit = lastVisitFromLines(h, lines.recordset, codes);
  }

  const expiringVouchers: MemberExpiringVoucher[] = vouchers.recordset.flatMap((v: { InventoryID: number; NameAr: string | null; ServiceID: number | null; ExpiresAt: Date }): MemberExpiringVoucher[] => {
    const exp = v.ExpiresAt instanceof Date ? v.ExpiresAt : new Date(v.ExpiresAt);
    const sid = Number(v.ServiceID);
    if (!Number.isFinite(exp.getTime()) || !Number.isSafeInteger(sid) || sid <= 0) return [];
    return [{
      id: String(v.InventoryID),
      title: String(v.NameAr || 'قسيمة CUT CLUB').trim().slice(0, 80),
      serviceId: sid,
      expiresAt: exp.toISOString(),
      daysLeft: daysLeft(exp, now),
    }];
  });
  return { lastVisit, expiringVouchers, coinMultiplier: coinMultiplierFrom(tier.recordset[0]?.PointsMultiplier) };
}
