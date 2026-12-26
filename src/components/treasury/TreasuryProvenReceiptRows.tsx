const money = new Intl.NumberFormat('ar-EG-u-nu-latn', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});

type ProvenReceiptRow = {
  reference: string;
  amount: number;
  party: { role: 'payer' | 'beneficiary'; displayName: string };
  route?: { from: string; to: string };
  financialClassification?: 'under-review';
};

export type ReceiptDetailsOutcome =
  | { kind: 'proven'; rows: ProvenReceiptRow[] }
  | { kind: 'denied' | 'unproved' };

/** Presentation contract only. The caller must obtain both authorization and proof server-side.
 * This component is not a source of identities, settlement routes or authoritative totals. */
export default function TreasuryProvenReceiptRows({ authorized, outcome, showAmount = true }: {
  authorized: boolean;
  outcome: ReceiptDetailsOutcome; showAmount?: boolean;
}) {
  if (!authorized || outcome.kind === 'denied') return null;

  const hasText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
  const valid = (row: ProvenReceiptRow) =>
    row && hasText(row.reference) && typeof row.amount === 'number'
    && Number.isSafeInteger(Math.round(row.amount * 100)) && row.amount > 0
    && (row.party?.role === 'payer' || row.party?.role === 'beneficiary') && hasText(row.party.displayName)
    && (!row.route || (hasText(row.route.from) && hasText(row.route.to)));

  if (outcome.kind !== 'proven' || !Array.isArray(outcome.rows) || outcome.rows.length === 0 || !outcome.rows.every(valid)
      || new Set(outcome.rows.map(row => row.reference.trim())).size !== outcome.rows.length) {
    return <p dir="rtl" role="status" className="mt-2 text-xs text-inherit">أطراف الحركة مش مؤكدة؛ مش هنعرض أسماء أو أطراف غير مثبتة.</p>;
  }

  return (
    <div dir="rtl" className="ms-2 mt-2 border-s border-current/25 ps-2 text-xs text-inherit">
      <p className="mb-1">من تفاصيل البند، مش مبالغ إضافية.</p>
      <ul className="divide-y divide-current/15" aria-label="أطراف الحركات المؤكدة">
        {outcome.rows.map(row => (
          <li key={row.reference} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 py-2">
            <span className="min-w-0 break-words">
              {row.financialClassification === 'under-review' ? 'المستفيد المسجّل في قيد التسوية'
                : row.party.role === 'payer' ? 'الدافع' : 'المستفيد'}: <bdi>{row.party.displayName}</bdi>
            </span>
            {showAmount && <span dir="ltr" className="tabular-nums">{money.format(row.amount)}</span>}
            {row.financialClassification === 'under-review' && (
              <p className="col-span-full">التصنيف المالي يحتاج مراجعة</p>
            )}
            {row.route && (
              <p className="col-span-full min-w-0 break-words">
                من: <bdi>{row.route.from}</bdi> · إلى: <bdi>{row.route.to}</bdi>
              </p>
            )}
            <bdi className="col-span-full min-w-0 break-all">{row.reference}</bdi>
          </li>
        ))}
      </ul>
    </div>
  );
}
