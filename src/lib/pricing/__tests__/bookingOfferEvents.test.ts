import { describe, expect, it } from "vitest";
import { cairoWeekdayMinute, isTimedOffer, offerApplies, offerRowToCandidate, offerWindowIncludes, type BookingOfferRow } from "../sources/bookingOffer";
import { priceCart } from "../engine";
import { DEFAULT_STACKING_POLICY } from "../policy";
import { parseBookingOfferInput, parseClock } from "../bookingOfferAdmin";
import { toPublicEvent, toPublicOffer } from "../bookingOffers";
import type { PricingContext } from "../types";

// Tuesday 2026-12-29: 12:00 UTC = 14:00 Cairo.
const tue14 = new Date("2026-12-29T12:00:00Z");
const tue17 = new Date("2026-12-29T15:00:00Z");
const wed14 = new Date("2026-12-30T12:00:00Z");
const TUE = 1 << 2;
const ctx = (at: Date, over: Partial<PricingContext> = {}): PricingContext => ({
  tenantId: "t", branchId: 1, at, clientId: null,
  lines: [{ lineId: "0", proId: 9, qty: 1, listPrice: 200 }, { lineId: "1", proId: 12, qty: 1, listPrice: 100 }], ...over,
});
const row = (over: Partial<BookingOfferRow> = {}): BookingOfferRow => ({
  OfferID: 7, TitleAr: "نص السعر التلات", TitleEn: null, Kind: "PERCENT", TargetProID: null, PercentOff: 50, FixedPrice: null,
  GiftProID: null, Audience: "ALL", BranchID: null, StartsOn: "2026-12-01", EndsOn: "2027-01-31", Status: "ACTIVE",
  DaysMask: TUE, StartMinute: 12 * 60, EndMinute: 16 * 60, ...over,
});

describe("booking offer events", () => {
  it("reads the Cairo weekday and minute", () => {
    expect(cairoWeekdayMinute(tue14)).toEqual({ weekday: 2, minute: 14 * 60 });
    expect(cairoWeekdayMinute(new Date("2026-12-29T22:30:00Z"))).toEqual({ weekday: 3, minute: 30 });
  });

  it("applies only on the chosen weekday inside the time window, end exclusive", () => {
    expect(offerWindowIncludes(row(), tue14)).toBe(true);
    expect(offerWindowIncludes(row(), tue17)).toBe(false);
    expect(offerWindowIncludes(row(), wed14)).toBe(false);
    expect(offerWindowIncludes(row(), new Date("2026-12-29T14:00:00Z"))).toBe(false); // 16:00 exactly
    expect(offerWindowIncludes(row({ DaysMask: null }), wed14)).toBe(true);
    expect(offerWindowIncludes(row({ StartMinute: null, EndMinute: null }), tue17)).toBe(true);
    expect(offerApplies(row(), { at: tue17, branchId: 1, clientId: null })).toBe(false);
  });

  it("an old offer with no event fields behaves as before", () => {
    const old = row({ TargetProID: 9, DaysMask: undefined, StartMinute: undefined, EndMinute: undefined });
    expect(isTimedOffer(old)).toBe(false);
    expect(offerWindowIncludes(old, wed14)).toBe(true);
  });

  it("an all-services percent event halves every line at the visit time", () => {
    const c = offerRowToCandidate(row(), ctx(tue14))!;
    expect(c).toMatchObject({ kind: "LINE_PERCENT", percent: 50, anyLine: true, ref: "booking-offer:7" });
    const cart = priceCart(ctx(tue14), [c], DEFAULT_STACKING_POLICY);
    expect(cart.subtotal).toBe(300);
    expect(cart.total).toBe(150);
    expect(offerRowToCandidate(row(), ctx(tue17))).toBeNull();
  });

  it("an all-services row can only be a percent offer", () => {
    expect(offerRowToCandidate(row({ Kind: "FIXED_PRICE", PercentOff: null, FixedPrice: 50 }), ctx(tue14))).toBeNull();
    expect(offerRowToCandidate(row({ Kind: "GIFT", PercentOff: null, GiftProID: 3 }), ctx(tue14))).toBeNull();
  });

  it("keeps a CUT CLUB voucher when it saves more on its line", () => {
    const voucher = { sourceId: "cut-club-voucher", ref: "cut-club-voucher:1", kind: "LINE_PERCENT" as const, labelAr: "قسيمتك", targetProId: 9, percent: 100, priority: 10 };
    const cart = priceCart(ctx(tue14), [voucher, offerRowToCandidate(row(), ctx(tue14))!], DEFAULT_STACKING_POLICY);
    expect(cart.total).toBe(50); // line 9 free by voucher, line 12 at half
  });

  it("lists events for the page and keeps them out of today's plain offers", () => {
    expect(toPublicOffer(row())).toBeNull();
    expect(toPublicEvent(row())).toMatchObject({ id: 7, kind: "PERCENT", serviceId: null, percent: 50, days: [2], startMinute: 720, endMinute: 960 });
    expect(toPublicEvent(row({ Kind: "GIFT", PercentOff: null, GiftProID: 3, TargetProID: 9 }))).toBeNull();
  });
});

describe("event admin input", () => {
  const base = { titleAr: "نص السعر", kind: "PERCENT", percentOff: 50, startsOn: "2026-12-01", endsOn: "2026-12-31", status: "ACTIVE" };
  it("reads days and times into a mask and minutes", () => {
    const r = parseBookingOfferInput({ ...base, allServices: true, days: [2, 4], startTime: "12:00", endTime: "16:00" }, { events: true });
    expect(r).toMatchObject({ ok: true, value: { targetProId: null, daysMask: 20, startMinute: 720, endMinute: 960 } });
    const all7 = parseBookingOfferInput({ ...base, targetProId: 9, days: [0, 1, 2, 3, 4, 5, 6] }, { events: true });
    expect(all7).toMatchObject({ ok: true, value: { daysMask: null } });
    expect(parseClock("24:00", true)).toBe(1440);
  });
  it("refuses events while the switch is off, and bad windows", () => {
    expect(parseBookingOfferInput({ ...base, allServices: true }, { events: false }).ok).toBe(false);
    expect(parseBookingOfferInput({ ...base, targetProId: 9, days: [2] }).ok).toBe(false);
    expect(parseBookingOfferInput({ ...base, targetProId: 9, startTime: "16:00", endTime: "12:00" }, { events: true }).ok).toBe(false);
    expect(parseBookingOfferInput({ ...base, targetProId: 9, startTime: "12:00" }, { events: true }).ok).toBe(false);
    expect(parseBookingOfferInput({ ...base, kind: "FIXED_PRICE", fixedPrice: 50, allServices: true }, { events: true }).ok).toBe(false);
    expect(parseBookingOfferInput({ ...base, targetProId: 9 })).toMatchObject({ ok: true, value: { daysMask: null, startMinute: null } });
  });
});
