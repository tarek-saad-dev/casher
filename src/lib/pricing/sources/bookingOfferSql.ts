import "server-only";
import { getPool, sql } from "@/lib/db";
import type { BookingOfferReader, BookingOfferRow } from "./bookingOffer";

/**
 * Event columns (migration 058) are read only once BOOKING_OFFER_EVENTS_ENABLED is on,
 * so this code runs safely before the migration is applied.
 */
export function bookingOfferEventsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOOKING_OFFER_EVENTS_ENABLED === "true";
}
export const EVENT_COLUMNS_SQL = ", o.DaysMask, o.StartMinute, o.EndMinute";

/** Live offers change rarely; keep them a minute per tenant so booking pages stay fast. */
const TTL_MS = 60_000;
const cache = new Map<string, { at: number; rows: readonly BookingOfferRow[] }>();

export function invalidateBookingOfferCache(): void {
  cache.clear();
}

/** Every offer that is ACTIVE and not ended before `day`, with the gift service's name and price. */
export async function readLiveBookingOffers(tenantId: string, day: string): Promise<readonly BookingOfferRow[]> {
  const events = bookingOfferEventsEnabled();
  const key = tenantId + "|" + day + "|" + (events ? "e" : "-");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
  const db = await getPool();
  const r = await db
    .request()
    .input("tenantId", sql.UniqueIdentifier, tenantId)
    .input("day", sql.Date, day)
    .query(`
      SELECT o.OfferID, o.TitleAr, o.TitleEn, o.Kind, o.TargetProID, o.PercentOff, o.FixedPrice,
             o.GiftProID, COALESCE(NULLIF(g.ProNameAr, N''), g.ProName) AS GiftNameAr, g.SPrice1 AS GiftListPrice,
             o.Audience, o.BranchID,
             CONVERT(char(10), o.StartsOn, 23) AS StartsOn, CONVERT(char(10), o.EndsOn, 23) AS EndsOn, o.Status
             ${events ? EVENT_COLUMNS_SQL : ""}
      FROM dbo.BookingOffer o
      LEFT JOIN dbo.TblPro g ON g.ProID = o.GiftProID AND g.TenantId = o.TenantId
      WHERE o.TenantId = @tenantId AND o.Status = N'ACTIVE' AND o.EndsOn >= @day AND o.StartsOn <= DATEADD(day, 60, @day)
      ORDER BY o.OfferID`);
  // Before the switch, an all-services row (possible only after 058) is never priced.
  const rows = (r.recordset as BookingOfferRow[]).filter((row) => events || row.TargetProID != null);
  cache.set(key, { at: Date.now(), rows });
  return rows;
}

export const sqlBookingOfferReader: BookingOfferReader = ({ tenantId, day }) => readLiveBookingOffers(tenantId, day);
