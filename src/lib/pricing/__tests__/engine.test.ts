import { describe, expect, it } from "vitest";
import { priceCart, quoteCart, DEFAULT_STACKING_POLICY, resolveStackingPolicy, type BenefitCandidate, type PricingContext } from "@/lib/pricing";

const ctx = (lines: PricingContext["lines"], extra: Partial<PricingContext> = {}): PricingContext => ({
  tenantId: "c9413a3e-dc87-4a70-bc6e-d00d76f9066b", branchId: 1, at: new Date("2027-01-05T10:00:00Z"), clientId: 7, lines, ...extra,
});
const haircut = { lineId: "a", proId: 10, qty: 1, listPrice: 200, nameAr: "حلاقة" };
const beard = { lineId: "b", proId: 11, qty: 1, listPrice: 100, nameAr: "دقن" };
const voucher = (id: number, proId: number, percent: number): BenefitCandidate => ({
  sourceId: "cut-club-voucher", ref: "voucher:" + id, kind: "LINE_PERCENT", labelAr: `قسيمتك ${percent}%`,
  targetProId: proId, percent, reservable: { kind: "CUT_CLUB_INVENTORY", inventoryId: id },
});

describe("priceCart", () => {
  it("no benefits: total equals catalog", () => {
    const r = priceCart(ctx([haircut, beard]), [], DEFAULT_STACKING_POLICY);
    expect(r).toMatchObject({ subtotal: 300, discount: 0, total: 300, reservations: [] });
  });

  it("20% voucher on haircut: 200 -> 160 and reserves it", () => {
    const r = priceCart(ctx([haircut, beard]), [voucher(5, 10, 20)], DEFAULT_STACKING_POLICY);
    expect(r.lines[0]).toMatchObject({ listTotal: 200, finalTotal: 160 });
    expect(r.lines[1].finalTotal).toBe(100);
    expect(r.total).toBe(260);
    expect(r.reservations).toEqual([{ kind: "CUT_CLUB_INVENTORY", inventoryId: 5 }]);
  });

  it("best voucher wins, the other is offered as an alternative", () => {
    const r = priceCart(ctx([haircut]), [voucher(1, 10, 20), voucher(2, 10, 50)], DEFAULT_STACKING_POLICY);
    expect(r.lines[0].finalTotal).toBe(100);
    expect(r.lines[0].applied.map((a) => a.ref)).toEqual(["voucher:2"]);
    expect(r.lines[0].alternatives).toEqual([{ ref: "voucher:1", labelAr: "قسيمتك 20%", amount: 40, sourceId: "cut-club-voucher" }]);
  });

  it("customer can switch a voucher off", () => {
    const r = priceCart(ctx([haircut], { excludedRefs: ["voucher:2"] }), [voucher(1, 10, 20), voucher(2, 10, 50)], DEFAULT_STACKING_POLICY);
    expect(r.lines[0].finalTotal).toBe(160);
  });

  it("one voucher is never used on two lines", () => {
    const two = [haircut, { ...haircut, lineId: "a2" }];
    const r = priceCart(ctx(two), [voucher(1, 10, 50)], DEFAULT_STACKING_POLICY);
    expect(r.lines.map((l) => l.finalTotal)).toEqual([100, 200]);
    expect(r.reservations).toHaveLength(1);
  });

  it("a voucher acts on single-unit lines only, like the cashier", () => {
    const r = priceCart(ctx([{ ...haircut, qty: 2 }]), [voucher(1, 10, 50)], DEFAULT_STACKING_POLICY);
    expect(r.lines[0]).toMatchObject({ listTotal: 400, finalTotal: 400 });
  });

  it("free service voucher (100%)", () => {
    const r = priceCart(ctx([haircut]), [voucher(1, 10, 100)], DEFAULT_STACKING_POLICY);
    expect(r.total).toBe(0);
  });

  it("package fixed price shows the original struck", () => {
    const pkg: BenefitCandidate = { sourceId: "package", ref: "package:3", kind: "LINE_FIXED_PRICE", labelAr: "سعر الباكدج", targetProId: 50, fixedUnitPrice: 1500 };
    const r = priceCart(ctx([{ lineId: "p", proId: 50, qty: 1, listPrice: 1800, packageId: 3 }]), [pkg], DEFAULT_STACKING_POLICY);
    expect(r.lines[0]).toMatchObject({ listTotal: 1800, finalTotal: 1500 });
    expect(r.discount).toBe(300);
  });

  it("a fixed price above the list price is ignored", () => {
    const pkg: BenefitCandidate = { sourceId: "package", ref: "package:3", kind: "LINE_FIXED_PRICE", labelAr: "x", targetProId: 50, fixedUnitPrice: 2000 };
    expect(priceCart(ctx([{ lineId: "p", proId: 50, qty: 1, listPrice: 1800 }]), [pkg], DEFAULT_STACKING_POLICY).total).toBe(1800);
  });

  it("first-visit 50% replaces smaller line discounts when it saves more", () => {
    const fv: BenefitCandidate = { sourceId: "first-visit", ref: "first-visit", kind: "CART_PERCENT", labelAr: "أول زيارة", percent: 50 };
    const r = priceCart(ctx([haircut, beard]), [voucher(1, 10, 20), fv], DEFAULT_STACKING_POLICY);
    expect(r.total).toBe(150);
    expect(r.cartBenefit?.ref).toBe("first-visit");
    expect(r.reservations).toEqual([]);
    expect(r.lines.map((l) => l.finalTotal)).toEqual([100, 50]);
  });

  it("line discounts kept when they beat the cart percent", () => {
    const fv: BenefitCandidate = { sourceId: "first-visit", ref: "first-visit", kind: "CART_PERCENT", labelAr: "أول زيارة", percent: 10 };
    const r = priceCart(ctx([haircut]), [voucher(1, 10, 50), fv], DEFAULT_STACKING_POLICY);
    expect(r.total).toBe(100);
    expect(r.cartBenefit).toBeNull();
  });

  it("gift line is added free on top", () => {
    const gift: BenefitCandidate = { sourceId: "campaign", ref: "gift:towel", kind: "GIFT_LINE", labelAr: "هدية الشهر", gift: { proId: 90, nameAr: "فوطة سخنة", listPrice: 50 } };
    const r = priceCart(ctx([haircut]), [voucher(1, 10, 20), gift], DEFAULT_STACKING_POLICY);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[1]).toMatchObject({ gift: true, listTotal: 50, finalTotal: 0 });
    expect(r).toMatchObject({ subtotal: 250, total: 160, discount: 90 });
  });

  it("STACK policy caps the combined line percent", () => {
    const campaign: BenefitCandidate = { sourceId: "campaign", ref: "dec", kind: "LINE_PERCENT", labelAr: "عرض ديسمبر", targetProId: 10, percent: 30 };
    const r = priceCart(ctx([haircut]), [voucher(1, 10, 50), campaign], { ...DEFAULT_STACKING_POLICY, perLine: "STACK", maxLinePercent: 60 });
    expect(r.lines[0].finalTotal).toBe(80);
  });

  it("ignores invalid percents and duplicate refs", () => {
    const bad: BenefitCandidate = { ...voucher(1, 10, 20), percent: 150 };
    const r = priceCart(ctx([haircut]), [bad, voucher(2, 10, 20), voucher(2, 10, 90)], DEFAULT_STACKING_POLICY);
    expect(r.total).toBe(160);
  });

  it("rounds half up to whole pounds", () => {
    const r = priceCart(ctx([{ lineId: "x", proId: 10, qty: 1, listPrice: 185 }]), [voucher(1, 10, 25)], DEFAULT_STACKING_POLICY);
    expect(r.lines[0].finalTotal).toBe(139);
  });
});

describe("resolveStackingPolicy", () => {
  it("falls back to default on bad JSON or values", () => {
    expect(resolveStackingPolicy("{")).toBe(DEFAULT_STACKING_POLICY);
    expect(resolveStackingPolicy('{"maxLinePercent":150}')).toBe(DEFAULT_STACKING_POLICY);
    expect(resolveStackingPolicy('{"perLine":"STACK","maxLinePercent":60}')).toMatchObject({ perLine: "STACK", maxLinePercent: 60 });
  });
});

describe("quoteCart", () => {
  it("a failing or slow source adds nothing, others still apply", async () => {
    const ok = { id: "cut-club-voucher", collect: async () => [voucher(1, 10, 20)] };
    const boom = { id: "campaign", collect: async () => { throw new Error("db down"); } };
    const slow = { id: "slow", collect: () => new Promise<never>(() => {}) };
    const errors: string[] = [];
    const r = await quoteCart(ctx([haircut]), [ok, boom, slow], { sourceTimeoutMs: 30, onSourceError: (id) => errors.push(id) });
    expect(r.total).toBe(160);
    expect(errors.sort()).toEqual(["campaign", "slow"]);
  });

  it("drops candidates a source claims for another source", async () => {
    const liar = { id: "campaign", collect: async () => [voucher(1, 10, 90)] };
    const r = await quoteCart(ctx([haircut]), [liar]);
    expect(r.total).toBe(200);
  });
});
