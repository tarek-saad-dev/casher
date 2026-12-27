import "server-only";
import { bookingOfferSource, cairoYmd, isTimedOffer, offerApplies, type BookingOfferRow } from "./sources/bookingOffer";
import { readLiveBookingOffers, sqlBookingOfferReader } from "./sources/bookingOfferSql";

/** Rollback switch for monthly booking offers and gifts. Off = nobody sees or gets an offer. */
export function bookingOffersEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOOKING_OFFERS_ENABLED === "true";
}

export function bookingOfferDiscountSource() {
  return bookingOfferSource(sqlBookingOfferReader);
}

export type PublicBookingOffer = {
  id: number;
  kind: "PERCENT" | "FIXED_PRICE" | "GIFT";
  serviceId: number;
  percent: number | null;
  fixedPrice: number | null;
  giftServiceId: number | null;
  giftNameAr: string | null;
  giftListPrice: number | null;
  titleAr: string;
  titleEn: string | null;
  endsOn: string;
};

export function toPublicOffer(r: BookingOfferRow): PublicBookingOffer | null {
  if (r.Kind !== "PERCENT" && r.Kind !== "FIXED_PRICE" && r.Kind !== "GIFT") return null;
  if (r.TargetProID == null) return null;
  return {
    id: r.OfferID,
    kind: r.Kind,
    serviceId: r.TargetProID,
    percent: r.PercentOff == null ? null : Number(r.PercentOff),
    fixedPrice: r.FixedPrice == null ? null : Math.round(Number(r.FixedPrice)),
    giftServiceId: r.GiftProID ?? null,
    giftNameAr: r.GiftNameAr ? String(r.GiftNameAr).slice(0, 80) : null,
    giftListPrice: r.GiftListPrice == null ? null : Math.round(Number(r.GiftListPrice)),
    titleAr: String(r.TitleAr).slice(0, 80),
    titleEn: r.TitleEn ? String(r.TitleEn).slice(0, 80) : null,
    endsOn: String(r.EndsOn).slice(0, 10),
  };
}

/** Offers anyone can see today at this branch (CUT CLUB-only offers come with the member quote). */
export async function listPublicBookingOffers(tenantId: string, branchId: number, at = new Date()): Promise<PublicBookingOffer[]> {
  const rows = await readLiveBookingOffers(tenantId, cairoYmd(at));
  return rows
    .filter((r) => r.Audience === "ALL" && !isTimedOffer(r) && offerApplies(r, { at, branchId, clientId: null }))
    .map(toPublicOffer)
    .filter((o): o is PublicBookingOffer => o !== null);
}

/**
 * An event the booking page prices per slot: weekdays and/or a time of day, or every
 * service. The page decides per visit time; the cashier engine decides again at the visit.
 */
export type PublicBookingEvent = {
  id: number;
  kind: "PERCENT" | "FIXED_PRICE";
  serviceId: number | null;
  percent: number | null;
  fixedPrice: number | null;
  titleAr: string;
  titleEn: string | null;
  /** Weekdays it runs, 0 = Sunday; empty = every day. */
  days: number[];
  startMinute: number | null;
  endMinute: number | null;
  startsOn: string;
  endsOn: string;
};

const EVENT_LOOKAHEAD_DAYS = 14;

export function toPublicEvent(r: BookingOfferRow): PublicBookingEvent | null {
  if (r.Kind !== "PERCENT" && r.Kind !== "FIXED_PRICE") return null;
  if (r.Kind === "FIXED_PRICE" && r.TargetProID == null) return null;
  const mask = r.DaysMask == null ? null : Number(r.DaysMask);
  return {
    id: r.OfferID,
    kind: r.Kind,
    serviceId: r.TargetProID ?? null,
    percent: r.PercentOff == null ? null : Number(r.PercentOff),
    fixedPrice: r.FixedPrice == null ? null : Math.round(Number(r.FixedPrice)),
    titleAr: String(r.TitleAr).slice(0, 80),
    titleEn: r.TitleEn ? String(r.TitleEn).slice(0, 80) : null,
    days: mask == null ? [] : [0, 1, 2, 3, 4, 5, 6].filter((d) => (mask & (1 << d)) !== 0),
    startMinute: r.StartMinute == null ? null : Number(r.StartMinute),
    endMinute: r.EndMinute == null ? null : Number(r.EndMinute),
    startsOn: String(r.StartsOn).slice(0, 10),
    endsOn: String(r.EndsOn).slice(0, 10),
  };
}

/** Events anyone can get at this branch within the next two weeks (empty until the events switch is on). */
export async function listPublicBookingEvents(tenantId: string, branchId: number, at = new Date()): Promise<PublicBookingEvent[]> {
  const { bookingOfferEventsEnabled } = await import("./sources/bookingOfferSql");
  if (!bookingOfferEventsEnabled()) return [];
  const today = cairoYmd(at);
  const until = cairoYmd(new Date(at.getTime() + EVENT_LOOKAHEAD_DAYS * 86_400_000));
  const rows = await readLiveBookingOffers(tenantId, today);
  return rows
    .filter((r) => r.Audience === "ALL" && r.Status === "ACTIVE" && (isTimedOffer(r) || r.TargetProID == null))
    .filter((r) => (r.BranchID == null || r.BranchID === branchId) && String(r.StartsOn).slice(0, 10) <= until)
    .map(toPublicEvent)
    .filter((e): e is PublicBookingEvent => e !== null)
    .slice(0, 20);
}
