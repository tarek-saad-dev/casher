import "server-only";
import { bookingOfferSource, cairoYmd, offerApplies, type BookingOfferRow } from "./sources/bookingOffer";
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
    .filter((r) => r.Audience === "ALL" && offerApplies(r, { at, branchId, clientId: null }))
    .map(toPublicOffer)
    .filter((o): o is PublicBookingOffer => o !== null);
}
