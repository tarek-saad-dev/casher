import { describe, expect, it } from "vitest";
import { cutClubVoucherSource, voucherRowToCandidate } from "@/lib/pricing/sources/cutClubVoucher";
import { priceCart, DEFAULT_STACKING_POLICY } from "@/lib/pricing";
import { parseBookingQuoteRequest } from "@/lib/pricing/bookingQuoteRequest";

const now = new Date("2027-01-05T10:00:00Z");
const row = (o: Partial<Parameters<typeof voucherRowToCandidate>[0]> = {}) => ({
  InventoryID: 9, ItemType: "DISCOUNT_PERCENT", Value: "20.00", ServiceID: 10, NameAr: "خصم 20% على حلاقة الشعر", NameEn: null, ExpiresAt: null, ...o,
});

describe("voucherRowToCandidate", () => {
  it("maps a discount voucher to a reservable line percent", () => {
    expect(voucherRowToCandidate(row(), now)).toMatchObject({
      ref: "cut-club-voucher:9", kind: "LINE_PERCENT", percent: 20, targetProId: 10,
      labelAr: "قسيمتك: خصم 20% على حلاقة الشعر", reservable: { kind: "CUT_CLUB_INVENTORY", inventoryId: 9 },
    });
  });
  it("free service is 100%", () => {
    expect(voucherRowToCandidate(row({ ItemType: "FREE_SERVICE", Value: null }), now)?.percent).toBe(100);
  });
  it("rejects expired, unbound, wrong type and bad percents", () => {
    expect(voucherRowToCandidate(row({ ExpiresAt: new Date("2027-01-01") }), now)).toBeNull();
    expect(voucherRowToCandidate(row({ ServiceID: null }), now)).toBeNull();
    expect(voucherRowToCandidate(row({ ItemType: "MYSTERY_BOX" }), now)).toBeNull();
    expect(voucherRowToCandidate(row({ Value: "100" }), now)).toBeNull();
    expect(voucherRowToCandidate(row({ Value: "12.5" }), now)).toBeNull();
  });
});

describe("cutClubVoucherSource", () => {
  const ctx = (clientId: number | null) => ({
    tenantId: "c9413a3e-dc87-4a70-bc6e-d00d76f9066b", branchId: 1, at: now, clientId,
    lines: [{ lineId: "0", proId: 10, qty: 1, listPrice: 200 }, { lineId: "1", proId: 10, qty: 1, listPrice: 200 }],
  });
  it("anonymous customers get nothing and the DB is not read", async () => {
    let calls = 0;
    const s = cutClubVoucherSource(async () => { calls++; return [row()]; });
    expect(await s.collect(ctx(null))).toEqual([]);
    expect(calls).toBe(0);
  });
  it("reads once with distinct service ids and feeds the engine", async () => {
    const seen: number[][] = [];
    const s = cutClubVoucherSource(async ({ proIds }) => { seen.push([...proIds]); return [row()]; });
    const c = ctx(7);
    const cart = priceCart(c, await s.collect(c), DEFAULT_STACKING_POLICY);
    expect(seen).toEqual([[10]]);
    expect(cart.lines.map((l) => l.finalTotal)).toEqual([160, 200]);
  });
});

describe("parseBookingQuoteRequest", () => {
  it("accepts a clean request and never a price", () => {
    expect(parseBookingQuoteRequest({ branchCode: "gleem", serviceIds: [10, 11], price: 1 })).toEqual({ branchCode: "GLEEM", serviceIds: [10, 11], excludedRefs: [], at: null });
  });
  it("rejects bad input", () => {
    expect(() => parseBookingQuoteRequest({ branchCode: "x y", serviceIds: [1] })).toThrow();
    expect(parseBookingQuoteRequest({ branchCode: "GLEEM", serviceIds: [] }).serviceIds).toEqual([]);
    expect(() => parseBookingQuoteRequest({ branchCode: "GLEEM", serviceIds: Array(13).fill(1) })).toThrow();
    expect(() => parseBookingQuoteRequest({ branchCode: "GLEEM", serviceIds: [1.5] })).toThrow();
  });
});
