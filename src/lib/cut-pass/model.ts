/**
 * CUT PASS: a prepaid card of visits sold at the cashier (owner's design, 2026-12-26).
 * Example: 4 hair and beard for 1000 EGP with 4 hot towels as a gift.
 *
 * Money rules (owner's yes 2026-12-27 to the design doc):
 * - The card is a catalog service (SaleProID) sold on a normal invoice. Coins come from that invoice
 *   (the existing EARN_SALE rule), so a visit used from the card earns no second coins.
 * - Barber target: the card's sale line counts for nobody; each visit counts on the day it is used,
 *   at its share of the price paid (UnitValue). Gift visits are worth 0.
 * Pure: shared by the admin API, the sale transaction and the tests.
 */

export class CutPassError extends Error {
  constructor(readonly code: string, readonly messageAr: string, readonly status = 409) {
    super(messageAr);
    this.name = 'CutPassError';
  }
}

export type PassProductItemInput = Readonly<{ proId: number; qty: number; isBonus: boolean }>;

export type PassProductInput = Readonly<{
  nameAr: string;
  nameEn: string | null;
  saleProId: number;
  validityDays: number;
  branchId: number | null;
  notesAr: string | null;
  items: readonly PassProductItemInput[];
}>;

const isPosInt = (n: unknown, max = 2147483647): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= max;

function cleanText(v: unknown, max: number): string | null {
  if (v == null) return null;
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}

/** Validates the admin's card definition. Throws CutPassError with an Arabic reason. */
export function parsePassProductInput(body: unknown): PassProductInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const nameAr = cleanText(b.nameAr, 80);
  if (!nameAr || nameAr.length < 2) throw new CutPassError('CUT_PASS_INVALID', 'اكتب اسم الكارت', 400);
  const saleProId = Number(b.saleProId);
  if (!isPosInt(saleProId)) throw new CutPassError('CUT_PASS_INVALID', 'اختار خدمة الكارت اللي هتتباع في الكاشير', 400);
  const validityDays = Number(b.validityDays);
  if (!isPosInt(validityDays, 730)) throw new CutPassError('CUT_PASS_INVALID', 'مدة الصلاحية لازم تكون من يوم لحد 730 يوم', 400);
  const branchRaw = b.branchId;
  const branchId = branchRaw == null || branchRaw === '' ? null : Number(branchRaw);
  if (branchId !== null && !isPosInt(branchId)) throw new CutPassError('CUT_PASS_INVALID', 'الفرع مش صحيح', 400);
  const rawItems = Array.isArray(b.items) ? b.items : [];
  if (rawItems.length < 1 || rawItems.length > 10)
    throw new CutPassError('CUT_PASS_INVALID', 'الكارت لازم يكون فيه من خدمة لـ10 خدمات', 400);
  const seen = new Set<string>();
  const items: PassProductItemInput[] = [];
  for (const r of rawItems) {
    const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const proId = Number(o.proId);
    const qty = Number(o.qty);
    const isBonus = o.isBonus === true;
    if (!isPosInt(proId)) throw new CutPassError('CUT_PASS_INVALID', 'فيه خدمة مش صحيحة في الكارت', 400);
    if (!isPosInt(qty, 50)) throw new CutPassError('CUT_PASS_INVALID', 'عدد كل خدمة من 1 لـ50', 400);
    if (proId === saleProId) throw new CutPassError('CUT_PASS_INVALID', 'خدمة الكارت نفسها مينفعش تبقى جوه الكارت', 400);
    const key = proId + ':' + (isBonus ? 1 : 0);
    if (seen.has(key)) throw new CutPassError('CUT_PASS_INVALID', 'نفس الخدمة متكررة، زوّد العدد بدل ما تكررها', 400);
    seen.add(key);
    items.push({ proId, qty, isBonus });
  }
  if (!items.some((i) => !i.isBonus)) throw new CutPassError('CUT_PASS_INVALID', 'لازم يكون فيه خدمة أساسية واحدة على الأقل مش هدية', 400);
  return { nameAr, nameEn: cleanText(b.nameEn, 80), saleProId, validityDays, branchId, notesAr: cleanText(b.notesAr, 300), items };
}

export type UnitPlan = Readonly<{ proId: number; isBonus: boolean; unitValue: number }>;

/**
 * One row per visit on the card. The price paid is shared over the main visits by each service's
 * list price (equal shares when no list price is known), in piasters, the rest on the last visit, so
 * the shares always add up to exactly what the customer paid. Gift visits are worth 0.
 */
export function planUnits(
  items: readonly PassProductItemInput[],
  listPrice: (proId: number) => number,
  paidAmount: number,
): UnitPlan[] {
  const paidMinor = Math.max(0, Math.round(paidAmount * 100));
  const main: { proId: number; weight: number }[] = [];
  const bonus: UnitPlan[] = [];
  for (const it of items) {
    for (let q = 0; q < it.qty; q++) {
      if (it.isBonus) bonus.push({ proId: it.proId, isBonus: true, unitValue: 0 });
      else main.push({ proId: it.proId, weight: Math.max(0, Number(listPrice(it.proId)) || 0) });
    }
  }
  if (main.length === 0) return bonus;
  const totalWeight = main.reduce((s, m) => s + m.weight, 0);
  const weights = totalWeight > 0 ? main.map((m) => m.weight) : main.map(() => 1);
  const sum = weights.reduce((s, w) => s + w, 0);
  const minor = weights.map((w) => Math.floor((paidMinor * w) / sum));
  minor[minor.length - 1]! += paidMinor - minor.reduce((s, v) => s + v, 0);
  return [...main.map((m, i) => ({ proId: m.proId, isBonus: false, unitValue: minor[i]! / 100 })), ...bonus];
}

export function passExpiry(purchasedAt: Date, validityDays: number): Date {
  return new Date(purchasedAt.getTime() + validityDays * 86400000);
}

/** Unit ids the POS sends to use from the customer's cards: unique positive ints, at most 20. */
export function parseCutPassUnitIds(v: unknown): number[] {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > 20) throw new CutPassError('CUT_PASS_INVALID', 'زيارات الكارت في الفاتورة مش صحيحة', 400);
  const out = new Set<number>();
  for (const x of v) {
    if (!isPosInt(x, Number.MAX_SAFE_INTEGER)) throw new CutPassError('CUT_PASS_INVALID', 'زيارات الكارت في الفاتورة مش صحيحة', 400);
    out.add(x);
  }
  if (out.size !== v.length) throw new CutPassError('CUT_PASS_INVALID', 'نفس زيارة الكارت متكررة في الفاتورة', 400);
  return [...out];
}
