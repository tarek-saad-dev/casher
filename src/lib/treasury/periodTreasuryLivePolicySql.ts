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

/** Walk civil dates in the report, not instants in the server's local timezone.
 * Preserve the legacy historical date presentation before the December cutover.
 * In a UTC+ locale, local midnight serializes to the previous UTC date; use
 * explicit UTC civil days for the corrected operational month and later.
 */
export function periodTreasuryDateKeys(monthStart: string, monthEnd: string): string[] {
  const liveMonth = monthStart >= TREASURY_PERIOD_LIVE_FROM;
  const suffix = liveMonth ? 'T00:00:00Z' : 'T00:00:00';
  const cursor = new Date(monthStart + suffix);
  const end = new Date(monthEnd + suffix);
  const keys: string[] = [];
  while (cursor <= end) {
    keys.push(cursor.toISOString().split('T')[0]);
    if (liveMonth) cursor.setUTCDate(cursor.getUTCDate() + 1);
    else cursor.setDate(cursor.getDate() + 1);
  }
  return keys;
}
