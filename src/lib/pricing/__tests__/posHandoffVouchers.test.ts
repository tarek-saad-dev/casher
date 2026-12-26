import { describe, expect, it } from "vitest";
import { applyHeldVouchersToLines } from "@/lib/pricing/posHandoffVouchers";

const line = (id: string, ProID: number, SPrice: number, Qty = 1) => ({ id, ProID, Qty, SPrice, Dis: 0, DisVal: 0, SPriceAfterDis: SPrice * Qty });

describe("applyHeldVouchersToLines", () => {
  it("applies the engine's whole-pound amount on the service line", () => {
    const r = applyHeldVouchersToLines([line("a", 10, 185), line("b", 11, 100)], [
      { inventoryId: 1, itemType: "DISCOUNT_PERCENT", value: 25, serviceId: 10, nameAr: "x" },
    ]);
    expect(r.lines[0]).toMatchObject({ Dis: 25, DisVal: 46, SPriceAfterDis: 139 });
    expect(r.lines[1]).toMatchObject({ Dis: 0, SPriceAfterDis: 100 });
    expect(r.applied).toHaveLength(1);
  });
  it("free service makes the line 0", () => {
    const r = applyHeldVouchersToLines([line("a", 10, 200)], [{ inventoryId: 1, itemType: "FREE_SERVICE", value: null, serviceId: 10, nameAr: "x" }]);
    expect(r.lines[0].SPriceAfterDis).toBe(0);
  });
  it("skips when the service is missing, already discounted or qty > 1", () => {
    const v = { inventoryId: 1, itemType: "DISCOUNT_PERCENT" as const, value: 20, serviceId: 10, nameAr: "x" };
    expect(applyHeldVouchersToLines([line("a", 11, 200)], [v]).skipped).toHaveLength(1);
    expect(applyHeldVouchersToLines([{ ...line("a", 10, 200), Dis: 10, DisVal: 20 }], [v]).skipped).toHaveLength(1);
    expect(applyHeldVouchersToLines([line("a", 10, 200, 2)], [v]).skipped).toHaveLength(1);
  });
  it("two vouchers for the same service use two lines", () => {
    const v = (id: number) => ({ inventoryId: id, itemType: "DISCOUNT_PERCENT" as const, value: 50, serviceId: 10, nameAr: "x" });
    const r = applyHeldVouchersToLines([line("a", 10, 200), line("b", 10, 200)], [v(1), v(2)]);
    expect(r.lines.map((l) => l.SPriceAfterDis)).toEqual([100, 100]);
  });
});
