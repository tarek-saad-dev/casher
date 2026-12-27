/**
 * Booking pricing engine: shared types.
 *
 * One engine prices a cart for the website booking flow, booking create and the
 * cashier. Each kind of discount is a DiscountSource that only proposes
 * candidate benefits; a separate StackingPolicy decides which apply. Adding a
 * new discount kind = a new source, with no change to the engine, the booking
 * screens or the POS (open/closed).
 */

/** One service (or package head) the customer picked. Prices are whole EGP from the catalog. */
export type PricingLine = Readonly<{
  lineId: string;
  proId: number;
  qty: number;
  /** Catalog price for one unit, before any benefit. */
  listPrice: number;
  /** Package this line heads, if any (package price lives on the head line). */
  packageId?: number | null;
  /** Display name, carried through for gift/receipt rendering. */
  nameAr?: string | null;
}>;

export type PricingContext = Readonly<{
  tenantId: string;
  branchId: number | null;
  /** Instant being priced (booking start, or now at the cashier). */
  at: Date;
  /** Verified customer (CUT CLUB session or POS-selected client). Null = anonymous. */
  clientId: number | null;
  lines: readonly PricingLine[];
  /** Booking being priced: vouchers this booking already holds count as available. */
  bookingId?: number | null;
  /** Benefit refs the customer chose to switch off (e.g. keep a voucher for later). */
  excludedRefs?: readonly string[];
}>;

export type BenefitKind =
  /** Percent off one line (CUT CLUB discount voucher, campaign % on a service). */
  | "LINE_PERCENT"
  /** Line sold at a fixed unit price (package price vs its original). */
  | "LINE_FIXED_PRICE"
  /** Extra free line added to the cart (gift of the month). */
  | "GIFT_LINE"
  /** Percent off the whole cart (first-visit referral). */
  | "CART_PERCENT";

export type BenefitCandidate = Readonly<{
  /** Source that proposed it, e.g. "cut-club-voucher". */
  sourceId: string;
  /** Stable reference, unique per candidate, e.g. "voucher:123" or "package:7". */
  ref: string;
  kind: BenefitKind;
  labelAr: string;
  labelEn?: string;
  /** Lines it may apply to (by service). LINE_* only. */
  targetProId?: number;
  /** LINE_PERCENT on every line of the cart (an all-services event); targetProId is then unset. */
  anyLine?: boolean;
  /** Percent 1..100 for LINE_PERCENT / CART_PERCENT. */
  percent?: number;
  /** Unit price for LINE_FIXED_PRICE. */
  fixedUnitPrice?: number;
  /** Gift line for GIFT_LINE. */
  gift?: Readonly<{ proId: number; nameAr: string; listPrice: number }>;
  /** Higher wins ties. */
  priority?: number;
  /**
   * Single-use item that must be reserved for the booking and claimed with the
   * invoice (CUT CLUB voucher). Each reservable ref may apply to one line only.
   */
  reservable?: Readonly<{ kind: "CUT_CLUB_INVENTORY"; inventoryId: number }>;
  /** Applies to one line of the cart at most, like a reservable item, without holding anything (school discount: one service a visit). */
  singleLine?: boolean;
  /** Expiry shown to the customer (ISO), when the benefit has one. */
  expiresAt?: string | null;
}>;

export type AppliedBenefit = Readonly<{
  sourceId: string;
  ref: string;
  kind: BenefitKind;
  labelAr: string;
  labelEn?: string;
  /** EGP taken off by this benefit on this line (whole pounds). */
  amount: number;
  percent?: number;
  reservable?: BenefitCandidate["reservable"];
}>;

export type PricedLine = Readonly<{
  lineId: string;
  proId: number;
  qty: number;
  nameAr?: string | null;
  listPrice: number;
  /** listPrice * qty */
  listTotal: number;
  /** What the customer pays for this line. */
  finalTotal: number;
  applied: readonly AppliedBenefit[];
  /** Other benefits that could apply here; the customer may switch. */
  alternatives: readonly Pick<AppliedBenefit, "ref" | "labelAr" | "amount" | "sourceId">[];
  /** True for a GIFT_LINE added by the engine. */
  gift?: boolean;
}>;

export type PricedCart = Readonly<{
  lines: readonly PricedLine[];
  subtotal: number;
  discount: number;
  total: number;
  /** Cart-level benefit actually applied (e.g. first visit), already spread into lines. */
  cartBenefit: AppliedBenefit | null;
  /** Reservable items the booking must hold, one per applied voucher. */
  reservations: readonly NonNullable<BenefitCandidate["reservable"]>[];
  /** Engine version, so a stored quote can be traced. */
  engine: "booking-pricing@1";
}>;

export type StackingPolicy = Readonly<{
  /** "BEST_ONE": one line benefit per line, the best for the customer. "STACK": multiply. */
  perLine: "BEST_ONE" | "STACK";
  /** Ceiling on the combined percent off one line (STACK only effectively). */
  maxLinePercent: number;
  /** Can a cart-level percent combine with line benefits? false = pick whichever saves more. */
  cartCombinesWithLine: boolean;
  /** Gift lines are added on top of any discount. */
  giftsAlwaysAdd: boolean;
}>;

export interface DiscountSource {
  readonly id: string;
  /** Propose candidates for this cart. Must never throw for "no benefit"; return []. */
  collect(ctx: PricingContext): Promise<readonly BenefitCandidate[]>;
}
