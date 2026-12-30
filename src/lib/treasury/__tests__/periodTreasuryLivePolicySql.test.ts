import { afterEach, expect, it } from 'vitest';
import { periodTreasuryLivePolicySql, TREASURY_PERIOD_LIVE_FROM } from '../periodTreasuryLivePolicySql';
import { resetCashMoveReversalColumnsCache, setCashMoveReversalColumnsCacheForTests } from '../liveCashMoveSql';

afterEach(resetCashMoveReversalColumnsCache);

it('preserves the historical period and filters both kinds of reversal on and after the cutover', () => {
  setCashMoveReversalColumnsCacheForTests(true);
  expect(TREASURY_PERIOD_LIVE_FROM).toBe('2026-12-01');
  expect(periodTreasuryLivePolicySql()).toBe('(cm.invDate < @livePeriodFrom OR (ISNULL(cm.IsReversed, 0) = 0 AND cm.ReversalOfCashMoveId IS NULL))');
});
it('does not refer to reversal columns absent on a legacy database', () => {
  setCashMoveReversalColumnsCacheForTests(false);
  expect(periodTreasuryLivePolicySql()).toBe('(cm.invDate < @livePeriodFrom OR (1=1))');
});
