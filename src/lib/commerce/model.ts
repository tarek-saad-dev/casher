/** CUT STORE domain rules. Pure functions: no database, no server imports. */

export const FULFILLMENT_TYPES = ['DELIVERY', 'PICKUP_BRANCH', 'PICKUP_WITH_BOOKING'] as const;
export type FulfillmentType = (typeof FULFILLMENT_TYPES)[number];

/** Card and wallet stay out until a payment gateway is chosen and contracted by the owner. */
export const PAYMENT_METHODS = ['CASH_ON_DELIVERY', 'PAY_AT_BRANCH', 'CARD', 'WALLET'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHODS_LIVE: readonly PaymentMethod[] = ['CASH_ON_DELIVERY', 'PAY_AT_BRANCH'];

export const ORDER_STATUSES = [
  'PENDING_PAYMENT', 'PLACED', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'SHIPPED',
  'OUT_FOR_DELIVERY', 'DELIVERED', 'PICKED_UP', 'DELIVERY_FAILED', 'CANCELLED', 'RETURNED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const STOCK_HOLD_BUCKETS = ['TESTER', 'INTERNAL_USE', 'DAMAGED', 'EXPIRED', 'QUARANTINE'] as const;
export type StockHoldBucket = (typeof STOCK_HOLD_BUCKETS)[number];

export const CATEGORY_KEYS = ['styling', 'hair-care', 'beard', 'shaving', 'body', 'tools', 'kits', 'gifts'] as const;
export type CategoryKey = (typeof CATEGORY_KEYS)[number];

/** Statuses that keep stock reserved. Leaving them releases or consumes the reservation. */
export const RESERVING_STATUSES: readonly OrderStatus[] = [
  'PENDING_PAYMENT', 'PLACED', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP',
];
/** Statuses where the units have left the shelf (stock is decremented once, on entry). */
export const HANDED_OVER_STATUSES: readonly OrderStatus[] = ['SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'PICKED_UP'];

const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ['PLACED', 'CANCELLED'],
  PLACED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['READY_FOR_PICKUP', 'SHIPPED', 'CANCELLED'],
  READY_FOR_PICKUP: ['PICKED_UP', 'CANCELLED'],
  SHIPPED: ['OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'DELIVERY_FAILED'],
  DELIVERY_FAILED: ['OUT_FOR_DELIVERY', 'RETURNED'],
  DELIVERED: ['RETURNED'],
  PICKED_UP: ['RETURNED'],
  CANCELLED: [],
  RETURNED: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus, fulfillment: FulfillmentType): boolean {
  if (!TRANSITIONS[from]?.includes(to)) return false;
  const pickup = fulfillment !== 'DELIVERY';
  if (pickup && ['SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED'].includes(to)) return false;
  if (!pickup && ['READY_FOR_PICKUP', 'PICKED_UP'].includes(to)) return false;
  return true;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * What a branch can still sell: on hand minus testers, salon use, damaged, expired and inspected
 * returns, minus units already promised to open orders. Never negative, whole units only,
 * even when the POS has let the shelf count go below zero.
 */
export function availableQty(args: { onHand: number; held: number; reserved: number }): number {
  const v = Number(args.onHand) - Math.max(0, Number(args.held) || 0) - Math.max(0, Number(args.reserved) || 0);
  return Number.isFinite(v) && v > 0 ? Math.floor(v + 1e-9) : 0;
}

export type PricedLineInput = { variantId: number; qty: number; unitPrice: number; maxPerOrder: number };
export type PricedLine = PricedLineInput & { discountValue: number; lineTotal: number };
export type OrderTotals = { lines: PricedLine[]; subtotal: number; discountTotal: number; shippingFee: number; grandTotal: number };

export class CommerceRuleError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

/** Prices an order from server-side prices only. Client-sent prices are never read. */
export function priceOrder(lines: PricedLineInput[], shippingFee: number): OrderTotals {
  if (!lines.length) throw new CommerceRuleError('EMPTY_CART', 'السلة فاضية');
  if (lines.length > 20) throw new CommerceRuleError('TOO_MANY_LINES', 'أقصى حد 20 منتج في الطلب');
  const seen = new Set<number>();
  const priced = lines.map((l) => {
    if (seen.has(l.variantId)) throw new CommerceRuleError('DUPLICATE_LINE', 'المنتج متكرر في الطلب');
    seen.add(l.variantId);
    if (!Number.isInteger(l.qty) || l.qty < 1) throw new CommerceRuleError('INVALID_QTY', 'الكمية لازم تكون رقم صحيح');
    if (l.qty > l.maxPerOrder) throw new CommerceRuleError('QTY_LIMIT', `أقصى كمية ${l.maxPerOrder} من المنتج ده في الطلب`);
    if (!(l.unitPrice > 0)) throw new CommerceRuleError('NOT_PRICED', 'المنتج ده مش متسعر', 409);
    const lineTotal = round2(l.unitPrice * l.qty);
    return { ...l, unitPrice: round2(l.unitPrice), discountValue: 0, lineTotal };
  });
  const subtotal = round2(priced.reduce((s, l) => s + l.lineTotal, 0));
  const discountTotal = 0;
  const fee = round2(Math.max(0, shippingFee));
  return { lines: priced, subtotal, discountTotal, shippingFee: fee, grandTotal: round2(subtotal - discountTotal + fee) };
}

/**
 * Picks the branch that hands over the order. Pickup: the chosen branch must hold every line.
 * Delivery: the first allowed branch (in order) that holds every line, so the order ships whole.
 */
export function chooseFulfillmentBranch(args: {
  fulfillment: FulfillmentType;
  requestedBranchId: number | null;
  allowedBranchIds: number[];
  needs: Array<{ proId: number; qty: number }>;
  available: (branchId: number, proId: number) => number;
}): number | null {
  const fits = (b: number) => args.needs.every((n) => args.available(b, n.proId) >= n.qty);
  if (args.fulfillment !== 'DELIVERY') {
    const b = args.requestedBranchId;
    return b != null && args.allowedBranchIds.includes(b) && fits(b) ? b : null;
  }
  return args.allowedBranchIds.find(fits) ?? null;
}

export function isValidSlug(s: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length >= 2 && s.length <= 120;
}

export function orderNumberFor(id: number, at: Date): string {
  const y = String(at.getUTCFullYear()).slice(2);
  return `CS${y}-${String(id).padStart(5, '0')}`;
}

/**
 * A list of whole ids written into SQL as `1,2,3`. The production database runs at an older
 * compatibility level without STRING_SPLIT, so id lists are inlined; every value must be a
 * positive safe integer or the call throws, so nothing else can reach the query text.
 */
export function sqlIntList(ids: readonly number[]): string {
  if (!ids.length) throw new CommerceRuleError('EMPTY_ID_LIST', 'قائمة فاضية');
  if (ids.length > 2000) throw new CommerceRuleError('ID_LIST_TOO_LONG', 'قائمة طويلة');
  for (const n of ids) if (!Number.isSafeInteger(n) || n <= 0) throw new CommerceRuleError('ID_INVALID', 'رقم غلط');
  return [...new Set(ids)].join(',');
}
/** The same ids as a one-column table: `(VALUES (1),(3)) AS name(col)`. */
export const sqlIntValues = (ids: readonly number[], name: string, col: string) =>
  `(VALUES ${sqlIntList(ids).split(',').map((n) => `(${n})`).join(',')}) AS ${name}(${col})`;
