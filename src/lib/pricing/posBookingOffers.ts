import { computeServiceLineTotals } from "@/lib/sales/service-line-totals";
import type { HandoffCartLine } from "./posHandoffVouchers";

/** One offer to apply on the cart a booking loads at the POS (amounts in whole pounds, from the engine). */
export type PosBookingOffer = Readonly<{
  kind: "DISCOUNT" | "GIFT";
  offerId: number;
  /** Service discounted, or the gift service. */
  proId: number;
  nameAr: string;
  /** EGP off the line, or the gift's value (it is added at 100% off). */
  amount: number;
  percent: number | null;
}>;

/**
 * Apply offer discounts to undiscounted lines of their service (a line a CUT CLUB
 * voucher already discounted keeps its voucher). Gift lines are built by the
 * caller, which knows the barber and cart shape; this returns what to add.
 */
export function applyBookingOffersToLines<T extends HandoffCartLine>(
  lines: readonly T[],
  offers: readonly PosBookingOffer[],
): { lines: T[]; applied: PosBookingOffer[]; gifts: PosBookingOffer[]; skipped: PosBookingOffer[] } {
  let out = [...lines];
  const applied: PosBookingOffer[] = [];
  const gifts: PosBookingOffer[] = [];
  const skipped: PosBookingOffer[] = [];
  for (const o of offers) {
    if (o.kind === "GIFT") {
      if (o.proId > 0 && o.amount >= 0) gifts.push(o);
      else skipped.push(o);
      continue;
    }
    const target = out.find((l) => l.ProID === o.proId && !(Number(l.DisVal) > 0) && !(Number(l.Dis) > 0));
    if (!target || !(o.amount > 0)) { skipped.push(o); continue; }
    const gross = Number(target.SPrice) * Math.max(1, Number(target.Qty) || 1);
    const amount = Math.min(o.amount, gross);
    const percent = o.percent ?? (gross > 0 ? Math.round((amount / gross) * 10000) / 100 : 0);
    const t = computeServiceLineTotals({ sPrice: target.SPrice, qty: target.Qty, discountValue: amount, discountPercent: percent });
    out = out.map((l) => (l.id === target.id ? { ...l, Dis: t.discountPercent, DisVal: t.discountValue, SPriceAfterDis: t.netAmount } : l));
    applied.push(o);
  }
  return { lines: out, applied, gifts, skipped };
}

/** Totals for a gift line: full value, 100% off. */
export function giftLineTotals(listPrice: number) {
  return computeServiceLineTotals({ sPrice: listPrice, qty: 1, discountValue: listPrice, discountPercent: 100 });
}
