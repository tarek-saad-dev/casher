import { findServiceRewardLine, type RewardCartLine } from "@/lib/cut-club/serviceRewardLine";
import { computeServiceLineTotals } from "@/lib/sales/service-line-totals";
import { lineBenefitAmount } from "./engine";

export type HandoffCartLine = RewardCartLine & { SPriceAfterDis: number };
export type UsedHeldVoucher = Readonly<{
  inventoryId: number;
  itemType: "FREE_SERVICE" | "DISCOUNT_PERCENT";
  value: number | null;
  serviceId: number;
  nameAr: string;
}>;

/**
 * Apply vouchers a booking held to the cart the booking loads at the POS, with
 * the exact amount the pricing engine showed the customer (whole pounds), on
 * one undiscounted single-unit line of the voucher's service — the same line
 * the cashier would pick by hand. Pure: returns new lines and what applied.
 */
export function applyHeldVouchersToLines<T extends HandoffCartLine>(
  lines: readonly T[],
  vouchers: readonly UsedHeldVoucher[],
): { lines: T[]; applied: UsedHeldVoucher[]; skipped: UsedHeldVoucher[] } {
  let out = [...lines];
  const applied: UsedHeldVoucher[] = [];
  const skipped: UsedHeldVoucher[] = [];
  for (const v of vouchers) {
    const kind = v.itemType;
    const percent = kind === "FREE_SERVICE" ? 100 : Number(v.value);
    const target = findServiceRewardLine(out, v.serviceId, kind);
    if (!target || !(percent >= 1 && percent <= 100)) { skipped.push(v); continue; }
    const amount = lineBenefitAmount(
      { lineId: target.id, proId: target.ProID, qty: target.Qty, listPrice: target.SPrice },
      { sourceId: "cut-club-voucher", ref: "pos:" + v.inventoryId, kind: "LINE_PERCENT", labelAr: v.nameAr,
        targetProId: v.serviceId, percent, reservable: { kind: "CUT_CLUB_INVENTORY", inventoryId: v.inventoryId } },
    );
    if (amount <= 0) { skipped.push(v); continue; }
    const t = computeServiceLineTotals({ sPrice: target.SPrice, qty: target.Qty, discountValue: amount, discountPercent: percent });
    out = out.map((l) => (l.id === target.id ? { ...l, Dis: t.discountPercent, DisVal: t.discountValue, SPriceAfterDis: t.netAmount } : l));
    applied.push(v);
  }
  return { lines: out, applied, skipped };
}
