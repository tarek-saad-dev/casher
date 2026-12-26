import { priceCart } from "./engine";
import { resolveStackingPolicy } from "./policy";
import type { BenefitCandidate, DiscountSource, PricedCart, PricingContext, StackingPolicy } from "./types";

export type QuoteOptions = Readonly<{
  policy?: StackingPolicy;
  /** Per-source time budget; a slow source contributes nothing rather than slowing the page. */
  sourceTimeoutMs?: number;
  onSourceError?: (sourceId: string, error: unknown) => void;
}>;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("PRICING_SOURCE_TIMEOUT")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * Collect candidates from every enabled source in parallel and price the cart.
 * A source that fails or times out adds no benefit: the customer may see a
 * higher price, never a discount the cashier would not honor.
 */
export async function quoteCart(
  ctx: PricingContext,
  sources: readonly DiscountSource[],
  opts: QuoteOptions = {},
): Promise<PricedCart> {
  const timeout = opts.sourceTimeoutMs ?? 1500;
  const results = await Promise.all(
    sources.map(async (s) => {
      try {
        const got = await withTimeout(s.collect(ctx), timeout);
        return got.filter((c) => c.sourceId === s.id);
      } catch (e) {
        opts.onSourceError?.(s.id, e);
        return [] as BenefitCandidate[];
      }
    }),
  );
  return priceCart(ctx, results.flat(), opts.policy ?? resolveStackingPolicy());
}
