import type { BenefitCandidate, DiscountSource, PricingContext } from "../types";

/**
 * Monthly booking offers and gifts (dbo.BookingOffer), managed from the cashier
 * admin page. PERCENT and FIXED_PRICE price the target service line; GIFT adds a
 * free service when the target service is in the cart. An offer counts when it
 * is ACTIVE and the visit's Cairo date is inside StartsOn..EndsOn (inclusive).
 * CUT_CLUB offers need a verified member; ALL offers apply to anyone.
 */
export const BOOKING_OFFER_SOURCE_ID = "booking-offer";

export type BookingOfferRow = Readonly<{
  OfferID: number;
  TitleAr: string;
  TitleEn: string | null;
  Kind: string;
  TargetProID: number;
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
  return row.Audience === "ALL" || row.Audience === "CUT_CLUB";
}

export function offerRowToCandidate(row: BookingOfferRow, ctx: PricingContext): BenefitCandidate | null {
  if (!positiveInt(row.OfferID) || !positiveInt(row.TargetProID)) return null;
  if (!offerApplies(row, ctx)) return null;
  const inCart = ctx.lines.some((l) => l.proId === row.TargetProID);
  if (!inCart) return null;
  const title = String(row.TitleAr || "").trim().slice(0, 80) || "عرض الشهر";
  const base = {
    sourceId: BOOKING_OFFER_SOURCE_ID,
    ref: "booking-offer:" + row.OfferID,
    labelAr: title,
    ...(row.TitleEn ? { labelEn: String(row.TitleEn).slice(0, 80) } : {}),
    targetProId: row.TargetProID,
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
