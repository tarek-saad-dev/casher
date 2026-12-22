import type { ReceiptAuditRow } from './retrospectiveReceiptAudit';

export type InlineReceiptGroup = 'employee' | 'cash' | 'review' | 'settlement';
export const INLINE_RECEIPT_PAGE_SIZE = 10;
export type InlineReceiptRow = Pick<ReceiptAuditRow, 'id' | 'date' | 'methodId' | 'amountCents' | 'treatment'> & {
  canCheckParty: boolean;
  pairedReceiptId?: number;
  recordedSettlementRef?: number;
};

/** A name-free bounded projection of one already-authorized, reconciled audit scope.
 * These rows explain existing amounts; they are never added to group or drawer totals.
 */
export function projectInlineReceiptGroup(rows: readonly ReceiptAuditRow[], group: InlineReceiptGroup, offset: number, reviewOrigins: ReadonlyMap<number, number> = new Map(), excludeInternalPairs = false) {
  const selected = rows.filter(row => group === 'employee'
    ? row.status === 'verified' && (row.treatment === 'employee-tips' || row.treatment === 'employee-funding')
    : group === 'review' ? row.status === 'review' && reviewOrigins.has(row.id)
    : group === 'settlement' ? row.status === 'verified' && row.treatment === 'employee-cash-settlements'
    : (row.status === 'verified' && ((row.treatment === 'internal-payment-transfer' && !excludeInternalPairs)
      || row.treatment === 'store-non-revenue-cash-in')));
  return {
    group, offset, count: selected.length,
    rows: selected.slice(offset, offset + INLINE_RECEIPT_PAGE_SIZE).map((row): InlineReceiptRow => ({
      id: row.id, date: row.date, methodId: row.methodId, amountCents: row.amountCents, treatment: row.treatment,
      canCheckParty: ((row.treatment === 'employee-tips' || row.treatment === 'employee-funding')
          && row.evidence?.kind === 'ledger-credit')
        || (row.treatment === 'employee-cash-settlements' && row.evidence?.kind === 'settlement')
        || (group === 'review' && reviewOrigins.has(row.id)),
      ...(group === 'review' ? { recordedSettlementRef: reviewOrigins.get(row.id) } : {}),
      ...(row.treatment === 'internal-payment-transfer' && row.evidence?.kind === 'cash-peer'
        ? { pairedReceiptId: row.evidence.id } : {}),
    })),
  };
}
