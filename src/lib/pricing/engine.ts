import type {
  AppliedBenefit,
  BenefitCandidate,
  PricedCart,
  PricedLine,
  PricingContext,
  PricingLine,
  StackingPolicy,
} from "./types";

/**
 * Pure pricing: same input, same output, no I/O. Shared by the website quote,
 * booking create and the cashier so the three can never disagree.
 * Money is whole EGP; every amount is rounded half-up per line.
 */

const money = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);
const validPercent = (p: unknown): p is number => typeof p === "number" && Number.isFinite(p) && p > 0 && p <= 100;

type Pair = { line: PricingLine; c: BenefitCandidate; amount: number };

/** EGP a line benefit takes off this line, ignoring other benefits. 0 = does not apply. */
export function lineBenefitAmount(line: PricingLine, c: BenefitCandidate): number {
  if (c.targetProId === undefined ? !(c.anyLine && c.kind === "LINE_PERCENT") : c.targetProId !== line.proId) return 0;
  const unit = money(line.listPrice);
  const qty = Number.isSafeInteger(line.qty) && line.qty > 0 ? line.qty : 0;
  if (unit <= 0 || qty === 0) return 0;
  if (c.kind === "LINE_PERCENT") {
    if (!validPercent(c.percent)) return 0;
    // A single-use voucher acts on a single-unit line only, the same rule the
    // cashier applies (serviceRewardLine.ts); an open offer covers the whole line.
    if (c.reservable && qty !== 1) return 0;
    return Math.min(unit * qty, money((unit * qty * c.percent) / 100));
  }
  if (c.kind === "LINE_FIXED_PRICE") {
    const fixed = c.fixedUnitPrice;
    if (typeof fixed !== "number" || !Number.isFinite(fixed) || fixed < 0 || fixed >= unit) return 0;
    return (unit - money(fixed)) * qty;
  }
  return 0;
}

function applied(c: BenefitCandidate, amount: number): AppliedBenefit {
  return {
    sourceId: c.sourceId,
    ref: c.ref,
    kind: c.kind,
    labelAr: c.labelAr,
    ...(c.labelEn ? { labelEn: c.labelEn } : {}),
    amount,
    ...(c.percent !== undefined ? { percent: c.percent } : {}),
    ...(c.reservable ? { reservable: c.reservable } : {}),
  };
}

const byBest = (a: Pair, b: Pair) =>
  b.amount - a.amount || (b.c.priority ?? 0) - (a.c.priority ?? 0) || a.c.ref.localeCompare(b.c.ref);

export function priceCart(
  ctx: PricingContext,
  candidates: readonly BenefitCandidate[],
  policy: StackingPolicy,
): PricedCart {
  const excluded = new Set(ctx.excludedRefs ?? []);
  const live = candidates.filter((c) => !excluded.has(c.ref));
  const seenRefs = new Set<string>();
  const unique = live.filter((c) => (seenRefs.has(c.ref) ? false : (seenRefs.add(c.ref), true)));

  const lineCands = unique.filter((c) => c.kind === "LINE_PERCENT" || c.kind === "LINE_FIXED_PRICE");
  const pairs: Pair[] = [];
  for (const line of ctx.lines)
    for (const c of lineCands) {
      const amount = lineBenefitAmount(line, c);
      if (amount > 0) pairs.push({ line, c, amount });
    }
  pairs.sort(byBest);

  // Line benefits: greedy best-first; a reservable item is used on one line only.
  const chosen = new Map<string, Pair[]>();
  const usedReservable = new Set<string>();
  const capFor = (line: PricingLine) => money(line.listPrice) * line.qty;
  for (const p of pairs) {
    if ((p.c.reservable || p.c.singleLine) && usedReservable.has(p.c.ref)) continue;
    const list = chosen.get(p.line.lineId) ?? [];
    if (policy.perLine === "BEST_ONE" && list.length > 0) continue;
    if (policy.perLine === "STACK") {
      const taken = list.reduce((s, x) => s + x.amount, 0);
      const cap = Math.floor((capFor(p.line) * policy.maxLinePercent) / 100);
      const room = Math.max(0, cap - taken);
      if (room <= 0) continue;
      p.amount = Math.min(p.amount, room);
    }
    list.push(p);
    chosen.set(p.line.lineId, list);
    if (p.c.reservable || p.c.singleLine) usedReservable.add(p.c.ref);
  }

  const subtotal = ctx.lines.reduce((s, l) => s + money(l.listPrice) * (l.qty > 0 ? l.qty : 0), 0);
  const lineSavings = [...chosen.values()].flat().reduce((s, p) => s + p.amount, 0);

  // Cart-level percent: combine, or keep whichever saves the customer more.
  const cartCands = unique.filter((c) => c.kind === "CART_PERCENT" && validPercent(c.percent));
  cartCands.sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0) || (b.priority ?? 0) - (a.priority ?? 0));
  const bestCart = cartCands[0] ?? null;
  let cartBenefit: AppliedBenefit | null = null;
  let cartAmount = 0;
  if (bestCart) {
    const base = policy.cartCombinesWithLine ? subtotal - lineSavings : subtotal;
    const amount = money((base * (bestCart.percent as number)) / 100);
    if (policy.cartCombinesWithLine || amount > lineSavings) {
      cartAmount = amount;
      cartBenefit = applied(bestCart, amount);
      if (!policy.cartCombinesWithLine) chosen.clear();
    }
  }

  // Spread the cart amount over lines in proportion; the last line absorbs rounding.
  const afterLine = ctx.lines.map((l) => {
    const total = money(l.listPrice) * (l.qty > 0 ? l.qty : 0);
    const off = (chosen.get(l.lineId) ?? []).reduce((s, p) => s + p.amount, 0);
    return { l, total, remaining: Math.max(0, total - off) };
  });
  const remainingSum = afterLine.reduce((s, x) => s + x.remaining, 0);
  let cartLeft = Math.min(cartAmount, remainingSum);
  const cartShare = new Map<string, number>();
  afterLine.forEach((x, i) => {
    if (cartAmount <= 0 || remainingSum <= 0) return;
    const share = i === afterLine.length - 1 ? cartLeft : Math.min(cartLeft, Math.round((cartAmount * x.remaining) / remainingSum));
    cartShare.set(x.l.lineId, Math.min(share, x.remaining));
    cartLeft -= Math.min(share, x.remaining);
  });

  const lines: PricedLine[] = afterLine.map(({ l, total, remaining }) => {
    const mine = chosen.get(l.lineId) ?? [];
    const share = cartShare.get(l.lineId) ?? 0;
    const appliedHere = mine.map((p) => applied(p.c, p.amount));
    if (cartBenefit && share > 0) appliedHere.push({ ...cartBenefit, amount: share });
    const chosenRefs = new Set(mine.map((p) => p.c.ref));
    const alternatives = pairs
      .filter((p) => p.line.lineId === l.lineId && !chosenRefs.has(p.c.ref))
      .map((p) => ({ ref: p.c.ref, labelAr: p.c.labelAr, amount: lineBenefitAmount(l, p.c), sourceId: p.c.sourceId }));
    return {
      lineId: l.lineId,
      proId: l.proId,
      qty: l.qty,
      ...(l.nameAr !== undefined ? { nameAr: l.nameAr } : {}),
      listPrice: money(l.listPrice),
      listTotal: total,
      finalTotal: Math.max(0, remaining - share),
      applied: appliedHere,
      alternatives,
    };
  });

  // Gifts: extra free lines, one per gift ref, on top of discounts.
  const gifts = unique.filter((c) => c.kind === "GIFT_LINE" && c.gift && money(c.gift.listPrice) >= 0);
  if (policy.giftsAlwaysAdd || lines.every((l) => l.applied.length === 0))
    for (const g of gifts) {
      const price = money(g.gift!.listPrice);
      lines.push({
        lineId: "gift:" + g.ref,
        proId: g.gift!.proId,
        qty: 1,
        nameAr: g.gift!.nameAr,
        listPrice: price,
        listTotal: price,
        finalTotal: 0,
        applied: [applied(g, price)],
        alternatives: [],
        gift: true,
      });
    }

  const fullSubtotal = lines.reduce((s, l) => s + l.listTotal, 0);
  const total = lines.reduce((s, l) => s + l.finalTotal, 0);
  const reservations = lines
    .flatMap((l) => l.applied)
    .filter((a) => a.reservable)
    .map((a) => a.reservable!);
  return {
    lines,
    subtotal: fullSubtotal,
    discount: fullSubtotal - total,
    total,
    cartBenefit,
    reservations,
    engine: "booking-pricing@1",
  };
}
