import { describe, expect, it } from "vitest";
import { offerRowToCandidate, offerApplies, cairoYmd, bookingOfferSource, type BookingOfferRow } from "../sources/bookingOffer";
import { priceCart } from "../engine";
import { DEFAULT_STACKING_POLICY } from "../policy";
import { parseBookingOfferInput } from "../bookingOfferAdmin";
import { applyBookingOffersToLines, giftLineTotals } from "../posBookingOffers";
import type { PricingContext } from "../types";

const at = new Date("2026-12-26T14:00:00Z"); // 16:00 Cairo, Dec 26
const ctx = (over: Partial<PricingContext> = {}): PricingContext => ({
  tenantId: "t", branchId: 1, at, clientId: null,
  lines: [{ lineId: "0", proId: 9, qty: 1, listPrice: 200 }], ...over,
});
const row = (over: Partial<BookingOfferRow> = {}): BookingOfferRow => ({
  OfferID: 5, TitleAr: "عرض ديسمبر", TitleEn: null, Kind: "PERCENT", TargetProID: 9, PercentOff: 20, FixedPrice: null,
  GiftProID: null, Audience: "ALL", BranchID: null, StartsOn: "2026-12-01", EndsOn: "2026-12-31", Status: "ACTIVE", ...over,
});

describe("booking offer source", () => {
  it("uses the Cairo date", () => {
    expect(cairoYmd(new Date("2026-12-31T22:30:00Z"))).toBe("2027-01-01");
  });

  it("percent offer prices the target line", () => {
    const c = offerRowToCandidate(row(), ctx())!;
    expect(c).toMatchObject({ kind: "LINE_PERCENT", percent: 20, targetProId: 9, ref: "booking-offer:5" });
    const cart = priceCart(ctx(), [c], DEFAULT_STACKING_POLICY);
    expect(cart.total).toBe(160);
  });

  it("fixed price offer sets the line price", () => {
    const c = offerRowToCandidate(row({ Kind: "FIXED_PRICE", PercentOff: null, FixedPrice: "150.00" }), ctx())!;
    expect(priceCart(ctx(), [c], DEFAULT_STACKING_POLICY).total).toBe(150);
  });

  it("gift offer adds a free line only when the target is in the cart", () => {
    const g = row({ Kind: "GIFT", PercentOff: null, GiftProID: 30, GiftNameAr: "فوطة سخنة", GiftListPrice: 50 });
    const c = offerRowToCandidate(g, ctx())!;
    const cart = priceCart(ctx(), [c], DEFAULT_STACKING_POLICY);
    expect(cart.total).toBe(200);
    expect(cart.lines.find((l) => l.gift)?.proId).toBe(30);
    expect(offerRowToCandidate(g, ctx({ lines: [{ lineId: "0", proId: 11, qty: 1, listPrice: 250 }] }))).toBeNull();
  });

  it("respects status, dates, branch and CUT CLUB audience", () => {
    expect(offerApplies(row({ Status: "PAUSED" }), ctx())).toBe(false);
    expect(offerApplies(row({ EndsOn: "2026-12-25" }), ctx())).toBe(false);
    expect(offerApplies(row({ StartsOn: "2026-12-27" }), ctx())).toBe(false);
    expect(offerApplies(row({ BranchID: 3 }), ctx())).toBe(false);
    expect(offerApplies(row({ Audience: "CUT_CLUB" }), ctx())).toBe(false);
    expect(offerApplies(row({ Audience: "CUT_CLUB" }), ctx({ clientId: 7 }))).toBe(true);
  });

  it("best one wins between a voucher and an offer on the same line", () => {
    const offer = offerRowToCandidate(row({ PercentOff: 30 }), ctx())!;
    const voucher = { sourceId: "cut-club-voucher", ref: "cut-club-voucher:1", kind: "LINE_PERCENT" as const, labelAr: "قسيمتك", targetProId: 9, percent: 20,
      reservable: { kind: "CUT_CLUB_INVENTORY" as const, inventoryId: 1 } };
    const cart = priceCart(ctx(), [voucher, offer], DEFAULT_STACKING_POLICY);
    expect(cart.total).toBe(140);
    expect(cart.reservations).toHaveLength(0);
  });

  it("source reads once and maps", async () => {
    const src = bookingOfferSource(async ({ day }) => { expect(day).toBe("2026-12-26"); return [row()]; });
    expect(await src.collect(ctx())).toHaveLength(1);
  });
});

describe("offer admin input", () => {
  it("accepts a valid percent offer and rejects bad ones", () => {
    const ok = parseBookingOfferInput({ titleAr: "عرض", kind: "PERCENT", targetProId: 9, percentOff: 20, startsOn: "2026-12-01", endsOn: "2026-12-31" });
    expect(ok.ok).toBe(true);
    expect(parseBookingOfferInput({ titleAr: "عرض", kind: "PERCENT", targetProId: 9, percentOff: 0, startsOn: "2026-12-01", endsOn: "2026-12-31" }).ok).toBe(false);
    expect(parseBookingOfferInput({ titleAr: "عرض", kind: "GIFT", targetProId: 9, startsOn: "2026-12-01", endsOn: "2026-12-31" }).ok).toBe(false);
    expect(parseBookingOfferInput({ titleAr: "عرض", kind: "PERCENT", targetProId: 9, percentOff: 10, startsOn: "2026-12-31", endsOn: "2026-12-01" }).ok).toBe(false);
  });
});

describe("POS offers", () => {
  const line = (over = {}) => ({ id: "a", ProID: 9, Qty: 1, SPrice: 200, Dis: 0, DisVal: 0, SPriceAfterDis: 200, ...over });
  it("discounts an undiscounted line and returns gifts", () => {
    const r = applyBookingOffersToLines([line()], [
      { kind: "DISCOUNT", offerId: 5, proId: 9, nameAr: "عرض", amount: 40, percent: 20 },
      { kind: "GIFT", offerId: 6, proId: 30, nameAr: "فوطة", amount: 50, percent: 100 },
    ]);
    expect(r.lines[0]).toMatchObject({ DisVal: 40, SPriceAfterDis: 160 });
    expect(r.gifts).toHaveLength(1);
    expect(giftLineTotals(50).netAmount).toBe(0);
  });
  it("leaves a line a voucher already discounted", () => {
    const r = applyBookingOffersToLines([line({ Dis: 20, DisVal: 40, SPriceAfterDis: 160 })], [
      { kind: "DISCOUNT", offerId: 5, proId: 9, nameAr: "عرض", amount: 60, percent: 30 },
    ]);
    expect(r.skipped).toHaveLength(1);
    expect(r.lines[0]!.DisVal).toBe(40);
  });
});
