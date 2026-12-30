import { describe, expect, it } from 'vitest';
import { NEW_REWARD_PRICES, NEW_BOX_PRICE } from '../../../scripts/cut-club/reward-prices-admin';
import { APPROVED_CATALOG } from '../../../scripts/cut-club/reward-catalog-setup-admin';

describe('CUT CLUB steeper reward prices (Tarek 2026-12-30)', () => {
  it('covers every published catalog reward, starting from its published price', () => {
    expect(NEW_REWARD_PRICES.map((p) => p.code).sort()).toEqual(APPROVED_CATALOG.map((p) => p.code).sort());
    for (const p of NEW_REWARD_PRICES) {
      const c = APPROVED_CATALOG.find((x) => x.code === p.code)!;
      expect(p.old).toEqual({ coins: c.priceCoins, gems: c.priceGems });
    }
  });
  it('only raises prices, keeps every reward priced and whole', () => {
    for (const p of NEW_REWARD_PRICES) {
      expect(p.next.coins).toBeGreaterThan(p.old.coins);
      expect(p.next.gems).toBeGreaterThanOrEqual(p.old.gems);
      expect(Number.isInteger(p.next.coins) && Number.isInteger(p.next.gems)).toBe(true);
    }
    expect(NEW_BOX_PRICE.next).toBeGreaterThan(NEW_BOX_PRICE.old);
  });
});
