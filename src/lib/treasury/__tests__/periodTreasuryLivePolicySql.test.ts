import { afterEach, expect, it } from 'vitest';
import { periodTreasuryDateKeys, periodTreasuryLivePolicySql, TREASURY_PERIOD_LIVE_FROM } from '../periodTreasuryLivePolicySql';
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

it('uses the exact inclusive civil date range after cutover, including the final day',()=>{
  const keys=periodTreasuryDateKeys('2026-12-01','2026-12-29');
  expect(keys).toHaveLength(29);
  expect(keys[0]).toBe('2026-12-01');
  expect(keys[28]).toBe('2026-12-29');
  expect(periodTreasuryDateKeys('2027-02-01','2027-02-28')[27]).toBe('2027-02-28');
});
it('leaves the old local historical date iteration unchanged',()=>{
  const start=new Date('2026-11-01T00:00:00');
  const stop=new Date('2026-11-30T00:00:00');
  const legacy:string[]=[];
  for(const cursor=start;cursor<=stop;cursor.setDate(cursor.getDate()+1))legacy.push(cursor.toISOString().split('T')[0]);
  expect(periodTreasuryDateKeys('2026-11-01','2026-11-30')).toEqual(legacy);
});
