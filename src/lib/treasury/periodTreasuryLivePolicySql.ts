import { liveCashMovePredicate } from './liveCashMoveSql';

/** Keep the existing historical period presentation through November 2026.
 * December onwards uses exactly the same operational live-movement policy as
 * the daily treasury and detailed movements. This is a read-only report basis,
 * not a ledger backfill or change to partner-profit calculations.
 */
export const TREASURY_PERIOD_LIVE_FROM = '2026-12-01';

export function periodTreasuryLivePolicySql(): string {
  return `(cm.invDate < @livePeriodFrom OR (${liveCashMovePredicate('cm')}))`;
}
