import type { BenefitCandidate, DiscountSource, PricingContext } from "../types";

/**
 * CUT CLUB vouchers the customer owns (reward store and mystery box prizes).
 * Only service-bound vouchers price a booking line: FREE_SERVICE (100%) and
 * DISCOUNT_PERCENT (1..99%) with a ServiceID, the same rules the cashier uses
 * (src/lib/cut-club/serviceRewardLine.ts). A voucher already held by another
 * booking (UsedBookingID set) is not offered again.
 */
export const CUT_CLUB_VOUCHER_SOURCE_ID = "cut-club-voucher";

export type VoucherRow = Readonly<{
  InventoryID: number;
  ItemType: string;
  Value: number | string | null;
  ServiceID: number | null;
  NameAr: string | null;
  NameEn: string | null;
  ExpiresAt: Date | null;
}>;

const positiveInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

export function voucherRowToCandidate(row: VoucherRow, now: Date): BenefitCandidate | null {
  if (!positiveInt(row.InventoryID) || !positiveInt(row.ServiceID)) return null;
  if (row.ExpiresAt instanceof Date && row.ExpiresAt.getTime() <= now.getTime()) return null;
  let percent: number;
  if (row.ItemType === "FREE_SERVICE") percent = 100;
  else if (row.ItemType === "DISCOUNT_PERCENT") {
    const p = Number(row.Value);
    if (!Number.isSafeInteger(p) || p < 1 || p > 99) return null;
    percent = p;
  } else return null;
  const name = String(row.NameAr || "").trim().slice(0, 80);
  return {
    sourceId: CUT_CLUB_VOUCHER_SOURCE_ID,
    ref: "cut-club-voucher:" + row.InventoryID,
    kind: "LINE_PERCENT",
    labelAr: name ? `قسيمتك: ${name}` : percent === 100 ? "قسيمتك: خدمة مجانية" : `قسيمتك ${percent}%`,
    ...(row.NameEn ? { labelEn: "Your voucher: " + String(row.NameEn).slice(0, 80) } : {}),
    targetProId: row.ServiceID,
    percent,
    priority: 10,
    reservable: { kind: "CUT_CLUB_INVENTORY", inventoryId: row.InventoryID },
    expiresAt: row.ExpiresAt instanceof Date ? row.ExpiresAt.toISOString() : null,
  };
}

export type VoucherReader = (input: { tenantId: string; clientId: number; proIds: readonly number[] }) => Promise<readonly VoucherRow[]>;

export function cutClubVoucherSource(read: VoucherReader): DiscountSource {
  return {
    id: CUT_CLUB_VOUCHER_SOURCE_ID,
    async collect(ctx: PricingContext) {
      if (!positiveInt(ctx.clientId)) return [];
      const proIds = [...new Set(ctx.lines.map((l) => l.proId).filter(positiveInt))];
      if (proIds.length === 0) return [];
      const rows = await read({ tenantId: ctx.tenantId, clientId: ctx.clientId, proIds });
      return rows.map((r) => voucherRowToCandidate(r, ctx.at)).filter((c): c is BenefitCandidate => c !== null);
    },
  };
}

/**
 * SQL reader: one indexed read on (ClientID, Status), tenant-bound through TblClient.
 * Kept here (not in the pure mapper) so tests never touch a database.
 */
export const sqlVoucherReader: VoucherReader = async ({ tenantId, clientId, proIds }) => {
  const { getPool, sql } = await import("@/lib/db");
  const db = await getPool();
  const req = db.request().input("tenant", sql.UniqueIdentifier, tenantId).input("clientId", sql.Int, clientId);
  const ids = proIds.slice(0, 30);
  ids.forEach((id, i) => req.input("p" + i, sql.Int, id));
  const result = await req.query<VoucherRow>(`
    SELECT TOP (50) i.InventoryID, s.ItemType, s.Value, s.ServiceID, s.NameAr, s.NameEn, i.ExpiresAt
    FROM dbo.TblClientInventory i
    INNER JOIN dbo.TblClient c ON c.ClientID = i.ClientID AND c.TenantId = @tenant
    INNER JOIN dbo.TblLoyaltyStoreItem s ON s.ItemID = i.ItemID
    WHERE i.ClientID = @clientId AND i.Status = 'ACTIVE' AND i.UsedBookingID IS NULL
      AND (i.ExpiresAt IS NULL OR i.ExpiresAt > GETDATE())
      AND s.ItemType IN ('FREE_SERVICE','DISCOUNT_PERCENT')
      AND s.ServiceID IN (${ids.map((_, i) => "@p" + i).join(",")})
    ORDER BY i.ExpiresAt ASC, i.InventoryID ASC
  `);
  return result.recordset;
};
