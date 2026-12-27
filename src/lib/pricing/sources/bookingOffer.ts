import type { BenefitCandidate, DiscountSource, PricingContext } from "../types";

/**
 * Monthly booking offers and gifts (dbo.BookingOffer), managed from the cashier
 * admin page. PERCENT and FIXED_PRICE price the target service line; GIFT adds a
 * free service when the target service is in the cart. An offer counts when it
 * is ACTIVE and the visit's Cairo date is inside StartsOn..EndsOn (inclusive).
 * CUT_CLUB offers need a verified member; ALL offers apply to anyone.
 * Events (owner request 2026-12-27): an offer may also be limited to weekdays
 * (DaysMask, bit 0 = Sunday) and to a time of day (StartMinute..EndMinute, Cairo,
 * end exclusive), and a PERCENT offer with no TargetProID covers every service.
 * All of it is judged at the visit time, never the time of booking.
 */
export const BOOKING_OFFER_SOURCE_ID = "booking-offer";

export type BookingOfferRow = Readonly<{
  OfferID: number;
  TitleAr: string;
  TitleEn: string | null;
  Kind: string;
  TargetProID: number | null;
  PercentOff: number | null;
  FixedPrice: number | string | null;
  GiftProID: number | null;
  GiftNameAr?: string | null;
  GiftListPrice?: number | string | null;
  Audience: string;
  BranchID: number | null;
  StartsOn: string;
  EndsOn: string;
  Status: string;
  /** Weekdays bitmask, bit 0 = Sunday … bit 6 = Saturday. NULL/absent = every day. */
  DaysMask?: number | null;
  /** Minutes from midnight, Cairo; both NULL/absent = all day. End is exclusive. */
  StartMinute?: number | null;
  EndMinute?: number | null;
}>;

const positiveInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

/** YYYY-MM-DD of an instant in Cairo. */
export function cairoYmd(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Weekday (0 = Sunday) and minute of the day of an instant in Cairo. */
export function cairoWeekdayMinute(at: Date): { weekday: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number(get("hour")) % 24;
  return { weekday: WEEKDAY[get("weekday")] ?? 0, minute: hour * 60 + Number(get("minute")) };
}

/** Does the event's weekday and time window include this instant? An offer with neither always does. */
export function offerWindowIncludes(row: Pick<BookingOfferRow, "DaysMask" | "StartMinute" | "EndMinute">, at: Date): boolean {
  const mask = row.DaysMask == null ? null : Number(row.DaysMask);
  const start = row.StartMinute == null ? null : Number(row.StartMinute);
  const end = row.EndMinute == null ? null : Number(row.EndMinute);
  if (mask == null && start == null && end == null) return true;
  const { weekday, minute } = cairoWeekdayMinute(at);
  if (mask != null && (!Number.isSafeInteger(mask) || (mask & (1 << weekday)) === 0)) return false;
  if (start != null || end != null) {
    if (start == null || end == null || !(start < end)) return false;
    if (minute < start || minute >= end) return false;
  }
  return true;
}

/** True when the offer depends on the visit's weekday or time (an event). */
export function isTimedOffer(row: Pick<BookingOfferRow, "DaysMask" | "StartMinute" | "EndMinute">): boolean {
  return row.DaysMask != null || row.StartMinute != null || row.EndMinute != null;
}

function ymd(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v ?? "").slice(0, 10);
}

/** Is the offer live for this context (status, dates, branch, audience)? */
export function offerApplies(row: BookingOfferRow, ctx: Pick<PricingContext, "at" | "branchId" | "clientId">): boolean {
  if (row.Status !== "ACTIVE") return false;
  const day = cairoYmd(ctx.at);
  if (day < ymd(row.StartsOn) || day > ymd(row.EndsOn)) return false;
  if (row.BranchID != null && ctx.branchId != null && row.BranchID !== ctx.branchId) return false;
  if (row.Audience === "CUT_CLUB" && !positiveInt(ctx.clientId)) return false;
  if (!offerWindowIncludes(row, ctx.at)) return false;
  return row.Audience === "ALL" || row.Audience === "CUT_CLUB";
}

export function offerRowToCandidate(row: BookingOfferRow, ctx: PricingContext): BenefitCandidate | null {
  if (!positiveInt(row.OfferID)) return null;
  const allServices = row.TargetProID == null;
  if (allServices ? row.Kind !== "PERCENT" : !positiveInt(row.TargetProID)) return null;
  if (!offerApplies(row, ctx)) return null;
  if (!allServices && !ctx.lines.some((l) => l.proId === row.TargetProID)) return null;
  const title = String(row.TitleAr || "").trim().slice(0, 80) || "عرض الشهر";
  const base = {
    sourceId: BOOKING_OFFER_SOURCE_ID,
    ref: "booking-offer:" + row.OfferID,
    labelAr: title,
    ...(row.TitleEn ? { labelEn: String(row.TitleEn).slice(0, 80) } : {}),
    ...(allServices ? { anyLine: true } : { targetProId: row.TargetProID as number }),
    priority: 20,
    expiresAt: null,
  } as const;
  if (row.Kind === "PERCENT") {
    const p = Number(row.PercentOff);
    if (!Number.isSafeInteger(p) || p < 1 || p > 100) return null;
    return { ...base, kind: "LINE_PERCENT", percent: p };
  }
  if (row.Kind === "FIXED_PRICE") {
    const price = Number(row.FixedPrice);
    if (!Number.isFinite(price) || price < 0) return null;
    return { ...base, kind: "LINE_FIXED_PRICE", fixedUnitPrice: Math.round(price) };
  }
  if (row.Kind === "GIFT") {
    if (!positiveInt(row.GiftProID)) return null;
    const listPrice = Math.max(0, Math.round(Number(row.GiftListPrice ?? 0)) || 0);
    return {
      ...base,
      kind: "GIFT_LINE",
      gift: { proId: row.GiftProID, nameAr: String(row.GiftNameAr || title).slice(0, 80), listPrice },
    };
  }
  return null;
}

export type BookingOfferReader = (input: { tenantId: string; day: string }) => Promise<readonly BookingOfferRow[]>;

export function bookingOfferSource(read: BookingOfferReader): DiscountSource {
  return {
    id: BOOKING_OFFER_SOURCE_ID,
    async collect(ctx: PricingContext) {
      if (ctx.lines.length === 0) return [];
      const rows = await read({ tenantId: ctx.tenantId, day: cairoYmd(ctx.at) });
      return rows.map((r) => offerRowToCandidate(r, ctx)).filter((c): c is BenefitCandidate => c !== null);
    },
  };
}
