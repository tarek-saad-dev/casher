/**
 * CUT STORE salon link (owner 2026-12-29): pure rules for products used on a visit, the barber's
 * tip, barber picks and try-at-next-visit requests. No database, safe in tests.
 */
import { CommerceRuleError } from './model';

export const MAX_VISIT_PRODUCTS = 8;
export const MAX_BARBER_PICKS = 12;
export const MAX_TIP_CHARS = 400;
export const MAX_PICK_NOTE_CHARS = 300;

const posInt = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

/** Products the barber used: distinct cashier product ids in the order picked, at most 8. */
export function parseVisitProducts(body: unknown): { invId: number; proIds: number[]; tipAr: string | null } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const invId = posInt(b.invId);
  if (!invId) throw new CommerceRuleError('INVOICE_INVALID', 'رقم الفاتورة غلط');
  const raw = Array.isArray(b.proIds) ? b.proIds : [];
  const proIds: number[] = [];
  for (const x of raw) {
    const id = posInt(x);
    if (!id) throw new CommerceRuleError('PRODUCT_INVALID', 'منتج غلط');
    if (!proIds.includes(id)) proIds.push(id);
  }
  if (proIds.length > MAX_VISIT_PRODUCTS) throw new CommerceRuleError('TOO_MANY', `أقصى ${MAX_VISIT_PRODUCTS} منتجات للزيارة`);
  const tip = typeof b.tipAr === 'string' ? b.tipAr.replace(/\s+/g, ' ').trim() : '';
  if (tip.length > MAX_TIP_CHARS) throw new CommerceRuleError('TIP_TOO_LONG', `النصيحة أقصاها ${MAX_TIP_CHARS} حرف`);
  return { invId, proIds, tipAr: tip || null };
}

/** A barber's picks: distinct store pages in order with an optional short note. */
export function parseBarberPicks(body: unknown): { empId: number; picks: Array<{ productId: number; noteAr: string | null }> } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const empId = posInt(b.empId);
  if (!empId) throw new CommerceRuleError('BARBER_INVALID', 'اختار الحلاق');
  const picks: Array<{ productId: number; noteAr: string | null }> = [];
  for (const x of Array.isArray(b.picks) ? b.picks : []) {
    const p = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const productId = posInt(p.productId);
    if (!productId) throw new CommerceRuleError('PRODUCT_INVALID', 'منتج غلط');
    if (picks.some((q) => q.productId === productId)) continue;
    const note = typeof p.noteAr === 'string' ? p.noteAr.replace(/\s+/g, ' ').trim() : '';
    if (note.length > MAX_PICK_NOTE_CHARS) throw new CommerceRuleError('NOTE_TOO_LONG', `الملاحظة أقصاها ${MAX_PICK_NOTE_CHARS} حرف`);
    picks.push({ productId, noteAr: note || null });
  }
  if (picks.length > MAX_BARBER_PICKS) throw new CommerceRuleError('TOO_MANY', `أقصى ${MAX_BARBER_PICKS} ترشيح للحلاق`);
  return { empId, picks };
}

/** The barber who did most of the visit's service lines (first on a tie), or null. */
export function mainBarber(lines: ReadonlyArray<{ EmpID: number | null }>): number | null {
  const count = new Map<number, number>();
  for (const l of lines) { const e = posInt(l.EmpID); if (e) count.set(e, (count.get(e) ?? 0) + 1); }
  let best: number | null = null; let n = 0;
  for (const [e, c] of count) if (c > n) { n = c; best = e; }
  return best;
}
