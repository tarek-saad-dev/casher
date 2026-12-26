'use client';

import Link from 'next/link';
import TreasuryInlineReceiptGroup from './TreasuryInlineReceiptGroup';
import { useEffect, useId, useState, type ReactNode } from 'react';
import type { TreasuryInvoicePeriodSummary } from '@/lib/reports/treasuryInvoiceReconciliation';
import { groupTreasuryCashInSources } from '@/lib/treasury/professionalCashInGroups';
import type { TreasuryIncomeItem } from '@/lib/treasury/incomeBreakdown';
import type { DailyTreasuryData } from '@/lib/types/treasury';

const money = new Intl.NumberFormat('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cents = (n: number) => Math.round(n * 100);

const sectionTone = {
  shop: 'border-success/25 bg-success-soft text-success',
  employee: 'border-info/25 bg-info-soft text-info',
  cash: 'border-primary/25 bg-primary/5 text-primary',
  review: 'border-warning/25 bg-warning-soft text-foreground',
} as const;

type PeriodRequest = { query: string; branchId: number; revision: number };

export default function TreasuryDailyIncomeSources({ sources, total, rawTotalForPeriod, children, periodSummary, periodRequest, professionalSources, receiptAuditHref, inlineReceipts }: {
  sources: DailyTreasuryData['incomeSources'];
  total: number;
  rawTotalForPeriod?: number;
  children?: ReactNode;
  periodSummary?: TreasuryInvoicePeriodSummary;
  periodRequest?: PeriodRequest;
  professionalSources?: DailyTreasuryData['professionalIncomeSources'];
  receiptAuditHref?: string;
  inlineReceipts?: { scope: string; branchId: number; revision: number; allowParty: boolean; excludeInternalPairs?: boolean };
}) {
  const reviewGroupId = useId();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ key: string; summary?: TreasuryInvoicePeriodSummary } | null>(null);
  const query = periodRequest?.query;
  const branchId = periodRequest?.branchId;
  const requestKey = periodRequest ? `${branchId}:${periodRequest.revision}:${query}` : undefined;
  const canReadPeriod = Array.isArray(sources) && open && Boolean(requestKey);
  useEffect(() => {
    if (!canReadPeriod || !requestKey || !query || branchId == null) return;
    const request = new AbortController();
    const params = new URLSearchParams(query);
    params.set('view', 'period-summary');
    params.set('expectedBranchId', String(branchId));
    const key = requestKey;
    async function load() {
      try {
        const response = await fetch(`/api/treasury/invoice-reconciliation?${params}`, { signal: request.signal, cache: 'no-store' });
        const payload = response.ok ? await response.json() : null;
        if (!request.signal.aborted) {
          setResult({ key, summary: payload?.branchId === branchId ? payload.periodSummary : undefined });
        }
      } catch {
        if (!request.signal.aborted) setResult({ key });
      }
    }
    void load();
    return () => request.abort();
  }, [canReadPeriod, requestKey, query, branchId]);

  if (sources === undefined) return null;
  const displayedResult = result?.key === requestKey ? result : null;
  const summary = periodSummary ?? displayedResult?.summary;
  const hasTotals = summary && Array.isArray(sources)
    && Object.values(summary).every(Number.isFinite)
    && cents(summary.totalCash) === cents(rawTotalForPeriod ?? total)
    && cents(summary.serviceCash) === cents(sources.find(source => source.key === 'services')?.amount ?? 0)
    && cents(summary.productCash) === cents(sources.find(source => source.key === 'products')?.amount ?? 0)
    && cents(summary.priorInvoiceServiceCash) + cents(summary.selectedPeriodServiceCash)
      + cents(summary.laterInvoiceServiceCash) + cents(summary.undatedInvoiceServiceCash) === cents(summary.serviceCash);
  const timingRows = hasTotals && summary ? [
    ['تحصيل خدمات فواتير الفترة', summary.selectedPeriodServiceCash],
    ['تحصيل فواتير خدمات من فترات سابقة', summary.priorInvoiceServiceCash],
    ['تحصيل خدمات فواتير بتاريخ لاحق', summary.laterInvoiceServiceCash],
    ['تحصيل خدمات فواتير بدون تاريخ مؤكد', summary.undatedInvoiceServiceCash],
  ] as const : null;

  const groups = professionalSources ? groupTreasuryCashInSources(professionalSources, total) : null;
  const renderSource = ({ key, label, amount }: TreasuryIncomeItem, nested = false) => (
    <div key={key} className={`grid grid-cols-[minmax(0,1fr)_auto] gap-2 py-2 ${nested ? 'text-xs' : ''}`}>
      <dt>{timingRows && key === 'services' ? 'تحصيل خدمات الصنايعية' : label}</dt>
      <dd className="tabular-nums" dir="ltr">{money.format(amount)}</dd>
      {key === 'services' && timingRows && (
        <dd className="col-span-full ms-2 mt-1 border-s border-border ps-2 text-xs">
          <dl className="space-y-1">
            {timingRows.filter(([, value], index) => index === 0 || value !== 0).map(([name, value]) => (
              <div key={name} className="flex flex-wrap justify-between gap-2">
                <dt>{name}</dt><dd className="tabular-nums" dir="ltr">{money.format(value)}</dd>
              </div>
            ))}
          </dl>
        </dd>
      )}
    </div>
  );

  return (
    <details dir="rtl" onToggle={event => {
      const nextOpen = event.currentTarget.open;
      if (!nextOpen) setResult(null);
      setOpen(nextOpen);
    }} className="rounded-xl border border-border bg-card p-4 text-foreground">
      <summary className="cursor-pointer text-sm font-semibold">تفصيل إجمالي الوارد</summary>
      {sources === null ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          تعذر مطابقة تفاصيل الوارد مع الإجمالي. حدّث البيانات وحاول مرة أخرى.
        </p>
      ) : (
        <>
          {hasTotals && summary && (
            <div className="mt-3 rounded-lg border border-success/20 bg-success-soft p-3">
              <div className="flex flex-wrap justify-between gap-2 text-sm font-semibold text-success">
                <span>صافي خدمات فواتير الفترة</span>
                <span className="tabular-nums" dir="ltr">{money.format(summary.employeeInvoiceNet)}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                حسب تاريخ الفاتورة، زي صافي إيراد الفواتير الفعلي في تقرير خدمات الصنايعية لنفس الفرع والفترة. للمقارنة فقط؛ مش مبلغ إضافي في الوارد.
                {query && /(?:^|&)(?:shiftMoveId|userId)=/.test(query) && ' الفلتر بتاع الوردية أو الكاشير ينطبق على التحصيل فقط.'}
              </p>
            </div>
          )}
          {periodRequest && open && !hasTotals && (
            <p role="status" className="mt-3 text-xs text-muted-foreground">
              {displayedResult ? 'تعذر تحميل مقارنة الفواتير لنفس بيانات الوارد. حدّث البيانات أو اختار فترة أقصر.' : 'جاري تحميل مقارنة الفواتير…'}
            </p>
          )}
          {sources.length === 0 && <p className="mt-3 text-sm text-muted-foreground">لا توجد حركات واردة في الفترة المحددة.</p>}
          <dl className="mt-3 divide-y divide-border text-sm">
            {groups ? groups.map(group => (
              <div key={group.key} id={group.key === 'review' ? reviewGroupId : undefined} data-cash-in-section={group.key} className={`mb-2 rounded-lg border p-3 ${sectionTone[group.key]}`}>
                <dt className="flex flex-wrap justify-between gap-2 text-sm font-semibold">
                  <span>{group.label}</span><span aria-label="المجموع الفرعي" className="tabular-nums" dir="ltr">{money.format(group.total)}</span>
                </dt>
                <dd className="mt-1 border-s border-current/25 ps-3">
                  <dl className="divide-y divide-current/15">{group.items.filter(item => item.key !== 'employee-cash-settlements').map(item => renderSource(item, true))}</dl>
                  {group.items.filter(item => item.key === 'employee-cash-settlements').map(item => (
                    <section key={item.key} aria-label="تسويات مستحقات الموظفين" className="mt-2 rounded border border-current/25 p-2">
                      <dl>{renderSource({ ...item, label: 'تسويات مستحقات الموظفين' }, true)}</dl>
                      <p className="text-xs">مبالغ من ضمن المجموعة دي، مش إيراد للمحل.</p>
                      {open && inlineReceipts && (
                        <TreasuryInlineReceiptGroup key={'settlement:' + inlineReceipts.branchId + ':' + inlineReceipts.revision + ':' + inlineReceipts.scope}
                          group="settlement" scope={inlineReceipts.scope} branchId={inlineReceipts.branchId} allowParty={inlineReceipts.allowParty} />
                      )}
                    </section>
                  ))}
                  {(group.key === 'employee' || group.key === 'cash') && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {group.key === 'employee' ? 'مبالغ تخص الموظفين، مش ربح للمحل.' : 'حركات للمطابقة، مش إيراد للمحل.'}
                    </p>
                  )}
                  {group.key === 'review' && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      دي مبالغ دخلت الخزنة، لكن نوعها المحاسبي مش مؤكد. مش معروضة كإيراد للمحل.
                    </p>
                  )}
                  {open && inlineReceipts && (group.key === 'employee' || group.key === 'cash' || group.key === 'review') && (
                    <TreasuryInlineReceiptGroup key={inlineReceipts.branchId + ':' + inlineReceipts.revision + ':' + inlineReceipts.scope}
                      group={group.key} scope={inlineReceipts.scope} branchId={inlineReceipts.branchId} allowParty={inlineReceipts.allowParty}
                      excludeInternalPairs={inlineReceipts.excludeInternalPairs}
                       reviewGroupId={groups.some(source => source.key === 'review') ? reviewGroupId : undefined} />
                  )}
                  {(group.key === 'employee' || group.key === 'cash' || group.key === 'review') && receiptAuditHref && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      الأسماء والأطراف مش جزء من الإجمالي ده.
                      {' '}<Link className="font-semibold underline" href={receiptAuditHref}>مراجعة الحركات المسجلة</Link>
                    </p>
                  )}
                </dd>
              </div>
            )) : sources.map(item => renderSource(item))}
            <div className="flex flex-wrap justify-between gap-2 py-2 font-semibold">
              <dt>{groups ? 'إجمالي الوارد المسجل للمطابقة (ج.م)' : 'إجمالي الوارد (ج.م)'}</dt><dd className="tabular-nums" dir="ltr">{money.format(total)}</dd>
            </div>
          </dl>
          {children}
        </>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        ده تفصيل للمبالغ الداخلة للخزنة، مش صافي الخزنة ولا ربح الشركة. ترحيل المرتبات الدفتري بلا حركة خزنة مش داخل في الإجمالي.
      </p>
    </details>
  );
}
