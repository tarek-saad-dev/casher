import type { StackingPolicy } from "./types";

/**
 * Default stacking policy (Tarek's booking design, 2026-12-25):
 * one benefit per service, the best one for the customer picked automatically;
 * a cart-level percent (first visit) competes with line benefits instead of
 * stacking; gifts are added on top.
 */
export const DEFAULT_STACKING_POLICY: StackingPolicy = Object.freeze({
  perLine: "BEST_ONE",
  maxLinePercent: 100,
  cartCombinesWithLine: false,
  giftsAlwaysAdd: true,
});

/**
 * Optional server-only override, BOOKING_PRICING_POLICY_JSON, e.g.
 * {"perLine":"STACK","maxLinePercent":60}. Invalid JSON or values fall back to
 * the default so a typo can never give away a bigger discount.
 */
export function resolveStackingPolicy(raw: string | undefined = process.env.BOOKING_PRICING_POLICY_JSON): StackingPolicy {
  if (!raw || raw.length > 1024) return DEFAULT_STACKING_POLICY;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return DEFAULT_STACKING_POLICY;
    const o = v as Record<string, unknown>;
    const perLine = o.perLine === undefined ? DEFAULT_STACKING_POLICY.perLine : o.perLine;
    const maxLinePercent = o.maxLinePercent === undefined ? DEFAULT_STACKING_POLICY.maxLinePercent : o.maxLinePercent;
    const cart = o.cartCombinesWithLine === undefined ? DEFAULT_STACKING_POLICY.cartCombinesWithLine : o.cartCombinesWithLine;
    const gifts = o.giftsAlwaysAdd === undefined ? DEFAULT_STACKING_POLICY.giftsAlwaysAdd : o.giftsAlwaysAdd;
    if (perLine !== "BEST_ONE" && perLine !== "STACK") return DEFAULT_STACKING_POLICY;
    if (typeof maxLinePercent !== "number" || !Number.isInteger(maxLinePercent) || maxLinePercent < 0 || maxLinePercent > 100)
      return DEFAULT_STACKING_POLICY;
    if (typeof cart !== "boolean" || typeof gifts !== "boolean") return DEFAULT_STACKING_POLICY;
    return Object.freeze({ perLine, maxLinePercent, cartCombinesWithLine: cart, giftsAlwaysAdd: gifts });
  } catch {
    return DEFAULT_STACKING_POLICY;
  }
}
