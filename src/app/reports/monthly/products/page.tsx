'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSession } from '@/hooks/useSession';

type ProductReport = {
  branchId: number;
  branchName: string;
  invoiceCount: number;
  total: number;
  page: number;
  pageSize: number;
  invoices: Array<{ invoiceId: number; invoiceDate: string; amount: number }>;
};

const currency = new Intl.NumberFormat('ar-EG', { style: 'currency', currency: 'EGP' });
const cairoMonth = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit',
}).formatToParts(new Date()).filter(part => part.type === 'year' || part.type === 'month')
  .sort((a, b) => a.type === b.type ? 0 : a.type === 'year' ? -1 : 1).map(part => part.value).join('-');

export default function ProductsReportPage() {
  const { viewBranch, activeBranch, loading } = useSession();
  const branch = viewBranch ?? activeBranch;
  if (!branch) return <p dir="rtl" role="status">{loading ? 'جاري تحميل الفرع…' : 'اختار فرع لعرض تقرير المنتجات.'}</p>;
  return <BranchProductsReport key={branch.branchId} branchId={branch.branchId} branchName={branch.branchName} />;
}

function BranchProductsReport({ branchId, branchName }: { branchId: number; branchName: string }) {
  const [month, setMonth] = useState(cairoMonth);
  const [page, setPage] = useState(1);
  const [report, setReport] = useState<ProductReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    const [year, monthNumber] = month.split('-');
    fetch(`/api/reports/monthly/products?${new URLSearchParams({year, month: monthNumber, page: String(page), expectedBranchId: String(branchId)})}`,
      { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('تعذر تحميل تقرير المنتجات. جرّب مرة تانية.');
        const data = await response.json() as ProductReport;
        if (data.branchId !== branchId) throw new Error('الفرع اتغير. افتح التقرير من جديد.');
        return data;
      })
      .then(data => { if (!controller.signal.aborted) setReport(data); })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [month, page, branchId]);

  function navigate(nextMonth: string, nextPage: number) {
    if (nextMonth === month && nextPage === page) return;
    setReport(null);
    setError('');
    setLoading(true);
    setMonth(nextMonth);
    setPage(nextPage);
  }

  return (
    <main dir="rtl" className="mx-auto max-w-5xl space-y-5 p-3 md:p-6">
      <header className="space-y-2">
        <Link href="/reports/monthly" className="text-sm text-primary underline">التقرير الشهري</Link>
        <h1 className="text-2xl font-bold">تقارير المنتجات</h1>
        <p className="text-sm text-muted-foreground">
          فواتير المنتجات فقط في فرع {branchName}، من ١ ديسمبر ٢٠٢٦. فواتير الخدمات والمختلطة مش داخلة هنا.
        </p>
      </header>
      <label className="flex flex-wrap items-center gap-3">
        <span>شهر التقرير</span>
        <input type="month" value={month} min="2026-12"
          onChange={event => { if (event.target.value) navigate(event.target.value, 1); }}
          className="rounded-md border bg-background px-3 py-2" />
      </label>
      {loading && <p role="status">جاري تحميل التقرير…</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {report && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <section className="rounded-xl border bg-card p-4"><h2>إجمالي قيمة الفواتير بعد الخصم</h2><p className="text-xl font-bold">{currency.format(report.total)}</p></section>
            <section className="rounded-xl border bg-card p-4"><h2>عدد الفواتير</h2><p className="text-xl font-bold">{report.invoiceCount.toLocaleString('ar-EG')}</p></section>
          </div>
          <p className="text-xs text-muted-foreground">الإجمالي قيمة الفواتير المسجلة، مش صافي الربح أو إجمالي التحصيل.</p>
          {report.invoiceCount === 0 ? <p>مفيش فواتير منتجات فقط في الفترة دي.</p> : (
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full min-w-72 text-start text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-start">رقم الفاتورة</th><th className="p-3 text-start">التاريخ</th><th className="p-3 text-start">القيمة</th></tr></thead>
                <tbody>{report.invoices.map(invoice => (
                  <tr key={invoice.invoiceId} className="border-t"><td className="p-3">{invoice.invoiceId}</td><td className="p-3">{invoice.invoiceDate}</td><td className="p-3">{currency.format(invoice.amount)}</td></tr>
                ))}</tbody>
              </table>
              <div className="flex items-center justify-between gap-3 border-t p-3">
                <button type="button" disabled={page <= 1} className="disabled:opacity-40" onClick={() => navigate(month, page - 1)}>السابق</button>
                <span>صفحة {page.toLocaleString('ar-EG')}</span>
                <button type="button" disabled={page * report.pageSize >= report.invoiceCount} className="disabled:opacity-40" onClick={() => navigate(month, page + 1)}>التالي</button>
              </div>
            </div>
          )}
        </>
      )}
    </main>
  );
}
