'use client';

import { useEffect, useId, useState } from 'react';
import { Banknote, Loader2, Users } from 'lucide-react';

type LedgerAmounts = {
  employeeEntitlements: number;
  employeeAdvancesReceivable: number;
};
type LedgerResult = { key: string; amounts: LedgerAmounts | null };

const money = new Intl.NumberFormat('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export interface TreasuryHoldBreakdownFilters {
  newDay: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  shiftMoveId: number | null;
  userId: number | null;
}

function parseLedgerAmounts(payload: unknown): LedgerAmounts | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { employeeEntitlements, employeeAdvancesReceivable } = payload as Partial<LedgerAmounts>;
  if (typeof employeeEntitlements !== 'number' || !Number.isFinite(employeeEntitlements)
    || typeof employeeAdvancesReceivable !== 'number' || !Number.isFinite(employeeAdvancesReceivable)) return null;
  return { employeeEntitlements, employeeAdvancesReceivable };
}

export default function TreasuryHoldBreakdown({
  filters,
  reloadSignal = 0,
  expectedBranchId,
  onBranchMismatch,
}: {
  filters: TreasuryHoldBreakdownFilters;
  reloadSignal?: number;
  expectedBranchId?: number;
  onBranchMismatch?: () => void;
}) {
  const headingId = useId();
  const [result, setResult] = useState<LedgerResult | null>(null);

  const params = new URLSearchParams();
  if (filters.newDay !== null) params.append('newDay', filters.newDay);
  if (filters.dateFrom) params.append('dateFrom', filters.dateFrom);
  if (filters.dateTo) params.append('dateTo', filters.dateTo);
  if (filters.shiftMoveId !== null) params.append('shiftMoveId', String(filters.shiftMoveId));
  if (filters.userId !== null) params.append('userId', String(filters.userId));
  if (expectedBranchId != null) params.set('expectedBranchId', String(expectedBranchId));
  const query = params.toString();
  const key = `${reloadSignal}:${query}`;
  const current = result?.key === key ? result : null;
  // This mirrors the existing ledger grouping by EntryDate, not receipt-date,
  // business-day attribution, shift or cashier.
  const start = filters.dateFrom ?? filters.newDay ?? filters.dateTo;
  const end = filters.dateTo ?? filters.newDay ?? filters.dateFrom;

  useEffect(() => {
    const request = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/treasury/hold-breakdown?${query}`, {
          signal: request.signal, cache: 'no-store',
        });
        if (!request.signal.aborted && response.status === 409) onBranchMismatch?.();
        const amounts = response.ok ? parseLedgerAmounts(await response.json()) : null;
        if (!request.signal.aborted) setResult({ key, amounts });
      } catch {
        if (!request.signal.aborted) setResult({ key, amounts: null });
      }
    }
    void load();
    return () => request.abort();
  }, [key, query, onBranchMismatch]);

  return (
    <section dir="rtl" aria-labelledby={headingId} aria-busy={!current}
      className="rounded-xl sm:rounded-2xl border border-border bg-card p-3 sm:p-5">
      <div className="mb-3 sm:mb-4 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={headingId} className="text-sm sm:text-base font-bold text-foreground">دفتر مستحقات الموظفين</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {start && end ? (
              <>قيود الفرع حسب تاريخ القيد: <bdi dir="ltr">{start}</bdi>
                {start !== end && <> لحد <bdi dir="ltr">{end}</bdi></>}.</>
            ) : 'كل تواريخ قيود الفرع.'}
            {' '}الأرقام من دفتر الموظفين، مش مبلغ محجوز في الخزنة.
          </p>
          {start && end && (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              أرصدة القيود خلال الفترة دي ما بتبينش إجمالي المستحقات المتراكمة.
            </p>
          )}
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            الوردية والكاشير بيحددوا حركات الخزنة فقط، مش قيود دفتر الموظفين.
          </p>
        </div>
        {!current && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin text-muted-foreground shrink-0" />}
      </div>
      {current && !current.amounts ? (
        <p role="alert" className="text-sm text-destructive">تعذر تحميل أرصدة دفتر الموظفين.</p>
      ) : (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-warning/25 bg-warning-soft p-3 sm:p-4">
            <dt className="mb-1.5 flex items-center gap-2 text-xs sm:text-sm text-muted-foreground">
              <Users aria-hidden="true" className="h-4 w-4 shrink-0 text-warning" /> أرصدة دائنة للموظفين
            </dt>
            <dd className="text-lg sm:text-2xl font-bold text-warning tabular-nums">
              <bdi dir="ltr">{current?.amounts ? money.format(current.amounts.employeeEntitlements) : '—'}</bdi>
              <span className="ms-1 text-xs font-normal">ج.م</span>
            </dd>
          </div>
          <div className="min-w-0 rounded-xl border border-border bg-muted p-3 sm:p-4">
            <dt className="mb-1.5 flex items-center gap-2 text-xs sm:text-sm text-muted-foreground">
              <Banknote aria-hidden="true" className="h-4 w-4 shrink-0 text-info" /> أرصدة مدينة على الموظفين
            </dt>
            <dd className="text-lg sm:text-2xl font-bold text-info tabular-nums">
              <bdi dir="ltr">{current?.amounts ? money.format(current.amounts.employeeAdvancesReceivable) : '—'}</bdi>
              <span className="ms-1 text-xs font-normal">ج.م</span>
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
