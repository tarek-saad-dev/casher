'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { treasuryInvoiceReconciliationCsv } from '@/lib/reports/treasuryInvoiceReconciliationCsv';
import { useSession } from '@/hooks/useSession';
import type { buildTreasuryInvoiceReconciliation, ReconciliationBasis } from '@/lib/reports/treasuryInvoiceReconciliation';

type Report = NonNullable<ReturnType<typeof buildTreasuryInvoiceReconciliation>> & {
  branchName: string;
  treasuryFilters: { newDay: string | null; shiftMoveId: number | null; userId: number | null; businessDayCashOnly: boolean };
};
const money = new Intl.NumberFormat('ar-EG-u-nu-latn', { style: 'currency', currency: 'EGP' });
const formatted = (amount: number | null) => amount === null ? '—' : money.format(amount);
const labels: Record<ReconciliationBasis, string> = {
  both: 'فاتورة وتحصيل في النطاقين',
  'invoice-period-only': 'فاتورة في التقرير، بلا وارد مطابق في النطاق المختار',
  'outside-invoice-period': 'تحصيل لفاتورة بتاريخ خارج الفترة',
  'product-only-company-excluded': 'تحصيل فاتورة منتجات مستبعدة من تقرير الشركة',
  'different-invoice-type': 'نوع فاتورة مختلف عن تقرير الموظفين',
  'missing-invoice': 'وارد برقم فاتورة، بدون سجل فاتورة مطابق في الفرع',
  'outside-employee-cohort': 'الفاتورة خارج نطاق تقرير الموظفين',
};

function downloadReconciliation(report: Report) {
  const csv = treasuryInvoiceReconciliationCsv(report.rows, labels);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `treasury-invoice-reconciliation-${report.fromDate}-${report.toDate}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function TreasuryInvoiceReconciliationView() {
  const { viewBranch, activeBranch, loading } = useSession();
  const query = useSearchParams();
  const branch = viewBranch ?? activeBranch;
  if (!branch) return <p role="status">{loading ? 'جاري تحميل الفرع…' : 'اختار الفرع الأول.'}</p>;
  return <BranchReport key={JSON.stringify([branch.branchId, query.toString()])} branchId={branch.branchId}
    branchName={branch.branchName} initialQuery={query.toString()} />;
}

function BranchReport({ branchId, branchName, initialQuery }: {
  branchId: number; branchName: string; initialQuery: string;
}) {
  const initial = new URLSearchParams(initialQuery);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo', dateStyle: 'short' }).format(new Date());
  const [from, setFrom] = useState(initial.get('dateFrom') ?? today);
  const [to, setTo] = useState(initial.get('dateTo') ?? today);
  const [query, setQuery] = useState(initialQuery);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(query);
    params.set('expectedBranchId', String(branchId));
    if (!params.has('dateFrom')) params.set('dateFrom', today);
    if (!params.has('dateTo')) params.set('dateTo', today);
    fetch('/api/treasury/invoice-reconciliation?' + params, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        const payload = await response.json();
        if (!response.ok || payload.branchId !== branchId) throw new Error(payload?.error ?? 'الفرع اتغير. حدّث التقرير.');
        if (!controller.signal.aborted) setReport(payload);
      })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [branchId, query, today]);

  function updateDates(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = new URLSearchParams(query);
    next.set('dateFrom', from);
    next.set('dateTo', to);
    if (next.toString() === query) return;
    setReport(null);
    setOffset(0);
    setError('');
    setLoading(true);
    setQuery(next.toString());
  }

  return <main dir="rtl" className="mx-auto max-w-7xl space-y-5 p-4">
    <Link href="/treasury/daily" className="text-sm text-primary underline">الخزنة اليومية</Link>
    <div>
      <h1 className="text-2xl font-bold">مطابقة الفواتير والخزنة</h1>
      <p className="text-muted-foreground">{branchName} · تاريخ الفاتورة غير تاريخ التحصيل. فرق الفترة مش معناه إن الفاتورة غير مدفوعة.</p>
    </div>
    <form onSubmit={updateDates} className="flex flex-wrap items-end gap-3">
      <label className="block text-sm">من<input required type="date" value={from} onChange={event => setFrom(event.target.value)} className="block rounded border bg-background p-2" /></label>
      <label className="block text-sm">إلى<input required type="date" value={to} onChange={event => setTo(event.target.value)} className="block rounded border bg-background p-2" /></label>
      <button type="submit" className="rounded border px-3 py-2">عرض الفترة</button>
    </form>
    {loading && <p role="status">جاري مطابقة الأرقام…</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {report && <>
      {Object.values(report.treasuryFilters).some(Boolean) &&
        <p className="text-sm text-muted-foreground">فلاتر يوم العمل والوردية والكاشير من شاشة الخزنة بتطبق على التحصيل فقط.</p>}
      <p className="text-sm text-muted-foreground">الفترة المعروضة: {report.fromDate} إلى {report.toDate}</p>
      <section aria-labelledby="three-source-comparison" className="space-y-2 rounded-xl border p-3">
        <h2 id="three-source-comparison" className="font-bold">مقارنة البنود الثلاثة بصافي الموظفين</h2>
        <p>خدمات الصنايعية <bdi>{money.format(report.totals.selectedTreasuryServiceCash)}</bdi> + مبيعات المنتجات <bdi>{money.format(report.totals.selectedTreasuryProductCash)}</bdi> + بنود مرتبطة بصنايعي ونوعها غير مسجّل <bdi>{money.format(report.totals.selectedTreasuryAssignedUntypedCash)}</bdi> = <bdi>{money.format(report.totals.threeTreasurySourcesCash)}</bdi>.</p>
        <p>صافي الفواتير الموزّع على الموظفين <bdi>{money.format(report.totals.employeeAllocatedInvoiceNet)}</bdi> · الفرق (التحصيل ناقص الصافي) <bdi>{money.format(report.totals.threeTreasurySourcesCashVsEmployeeNetDifference)}</bdi>.</p>
        <p className="text-sm text-muted-foreground">المقارنة دي بين تحصيل الخزنة وصافي الفواتير، والفرق مش عجز خزنة. البنود التانية غير المصنّفة مش داخلة في الجمع ده.</p>
      </section>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {([
          ['صافي فواتير تقرير الموظفين', report.totals.employeeCohortInvoiceNet],
          ['الصافي الموزّع على الموظفين', report.totals.employeeAllocatedInvoiceNet],
          ['التحصيل في الفترة لنفس مجموعة الفواتير', report.totals.invoiceCohortSelectedCash],
          ['تحصيل فواتير أخرى في الفترة', report.totals.otherInvoiceSelectedCash],
          ['وارد آخر أو غير مربوط بفاتورة', report.totals.nonInvoiceOrUnlinkedCash],
          ['إجمالي وارد الخزنة', report.totals.totalTreasuryCash],
          ['نصيب خدمات الصنايعية من التحصيل', report.totals.selectedTreasuryServiceCash],
          ['نصيب المنتجات من التحصيل', report.totals.selectedTreasuryProductCash],
          ['تحصيل فواتير غير مصنّف أو محتاج مطابقة', report.totals.linkedUnclassifiedSaleCash],
          ['فرق صافي نفس الفواتير وتحصيلها في الفترة', report.totals.employeeInvoiceNetVsSameCohortCashDifference],
          ['فرق صافي الموظفين والتحصيل الموزّع لخدماتهم', report.totals.employeeNetVsServiceCashDifference],
        ] as const).map(([label, amount]) => <div key={label} className="rounded-xl border p-3">
          <dt className="text-sm">{label}</dt><dd className="font-bold"><bdi>{money.format(amount)}</bdi></dd>
        </div>)}
      </dl>
      <p className="text-sm text-muted-foreground">الوارد = تحصيل فواتير التقرير + تحصيل الفواتير الأخرى + الوارد الآخر. الجدول مرتب حسب أكبر فرق بين صافي الموظفين والتحصيل الموزّع للخدمات.</p>
      <button type="button" className="rounded border px-3 py-2" disabled={report.rows.length === 0} onClick={() => downloadReconciliation(report)}>تنزيل تفاصيل المطابقة (CSV)</button>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[60rem] text-right text-sm">
          <thead><tr>{['الفاتورة / التاريخ', 'المطابقة', 'صافي الفاتورة', 'صافي الموظفين', 'التحصيل', 'تحصيل الخدمات', 'تحصيل المنتجات', 'غير مصنّف', 'تحصيل بنود أخرى'].map(label =>
            <th scope="col" key={label} className="p-2">{label}</th>)}</tr></thead>
          <tbody>{report.rows.slice(offset, offset + 50).map(row =>
            <tr className="border-t" key={JSON.stringify([row.branchId, row.invoiceType, row.invoiceId])}>
              <td className="p-2">#{row.invoiceId} · {row.invoiceType}<br />{row.invoiceDate ?? '—'}</td>
              <td className="p-2">{labels[row.basis]}</td>
              {[row.invoiceNet, row.employeeNet, row.selectedCash, row.selectedServiceCash, row.selectedProductCash, row.selectedUnclassifiedCash, row.selectedOtherInvoiceCash].map((value, i) =>
                <td key={i} className="p-2"><bdi>{formatted(value)}</bdi></td>)}
            </tr>
          )}</tbody>
        </table>
        {report.rows.length === 0 && <p className="p-3">لا توجد فواتير في النطاق.</p>}
        <div className="flex justify-between border-t p-3 text-sm">
          <button type="button" className="disabled:opacity-40" disabled={offset === 0} onClick={() => setOffset(offset - 50)}>السابق</button>
          <span>{report.rows.length.toLocaleString('ar-EG-u-nu-latn')} فاتورة</span>
          <button type="button" className="disabled:opacity-40" disabled={offset + 50 >= report.rows.length} onClick={() => setOffset(offset + 50)}>التالي</button>
        </div>
      </div>
    </>}
  </main>;
}
