import { applyInternalPaymentTransferSql } from './internalPaymentTransferSql';
import type { TreasurySummary } from '@/lib/types/treasury';

export function scopedInternalTransferTotalsSql(where: string) {
  return `
    WITH scoped AS (
      SELECT DISTINCT cm.ID
      FROM dbo.TblCashMove cm
      LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
      WHERE ${where}
    )
    SELECT SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END) AS transferIn,
           SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END) AS transferOut
    FROM scoped thisLeg
    INNER JOIN dbo.TblCashMove cm ON cm.ID = thisLeg.ID
    ${applyInternalPaymentTransferSql()}
    WHERE EXISTS (SELECT 1 FROM scoped peer WHERE peer.ID = internalTransfer.PeerCashMoveId);`;
}

const cents = (amount: unknown) => typeof amount === 'number' && Number.isSafeInteger(Math.round(amount * 100))
  ? Math.round(amount * 100) : null;

export function netTreasuryMovementTotals(
  summary: TreasurySummary,
  pair: { transferIn?: unknown; transferOut?: unknown } | undefined,
) {
  const incoming = cents(pair?.transferIn), outgoing = cents(pair?.transferOut);
  const rawIn = cents(summary.totalInflow), rawOut = cents(summary.totalOutflow), net = cents(summary.grandNet);
  if (incoming === null || incoming <= 0 || incoming !== outgoing || rawIn === null || rawOut === null
    || rawIn - rawOut !== net || incoming > rawIn || incoming > rawOut) return undefined;
  return { totalInflow: (rawIn - incoming) / 100, totalOutflow: (rawOut - incoming) / 100,
    internalTransferAmount: incoming / 100 };
}

/** Raw receipt evidence/close stay unchanged; only remove the visible complete bucket. */
export function omitPairedTransferSource<T extends { key: string; amount: number }>(rows: readonly T[], amount: number): T[] | undefined {
  const transfers = rows.filter(row => row.key === 'internal-payment-transfers');
  if (transfers.length !== 1 || cents(transfers[0].amount) !== cents(amount)) return undefined;
  return rows.filter(row => row.key !== 'internal-payment-transfers');
}

/** Do not mix adjusted cards with stale or differently classified detail rows. */
export function resolveAdjustedTreasuryPresentation<T extends { key: string; amount: number }>(
  totals: ReturnType<typeof netTreasuryMovementTotals>,
  sources: readonly T[] | null | undefined,
  professionalSources?: readonly T[],
) {
  if (!totals || !sources) return undefined;
  const adjusted = omitPairedTransferSource(sources, totals.internalTransferAmount);
  const adjustedProfessional = professionalSources && omitPairedTransferSource(professionalSources, totals.internalTransferAmount);
  if (!adjusted || (professionalSources && !adjustedProfessional)) return undefined;
  return { totals, sources: adjusted, professionalSources: adjustedProfessional };
}
