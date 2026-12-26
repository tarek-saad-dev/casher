'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { ProductDashboardAvailability } from '@/lib/reports/productDashboardAvailability';
import { useSession } from '@/hooks/useSession';

type ProductReport = {
  branchId: number;
  branchName: string;
  invoiceCount: number;
  total: number;
  page: number;
  pageSize: number;
  dashboard?: ProductDashboardAvailability;
  invoices: Array<{ invoiceId: number; invoiceDate: string; amount: number }>;
};

const currency = new Intl.NumberFormat('ar-EG-u-nu-latn', { style: 'currency', currency: 'EGP' });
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
          فواتير المنتجات فقط في فرع {branchName}، من 1 ديسمبر 2026. فواتير الخدمات والمختلطة مش داخلة هنا.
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
            <section className="rounded-xl border bg-card p-4"><h2>عدد الفواتير</h2><p className="text-xl font-bold">{report.invoiceCount.toLocaleString('ar-EG-u-nu-latn')}</p></section>
          </div>
          <p className="text-xs text-muted-foreground">الإجمالي قيمة الفواتير المسجلة، مش صافي الربح أو إجمالي التحصيل.</p>
          <ProductDashboard dashboard={report.dashboard} />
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
                <span>صفحة {page.toLocaleString('ar-EG-u-nu-latn')}</span>
                <button type="button" disabled={page * report.pageSize >= report.invoiceCount} className="disabled:opacity-40" onClick={() => navigate(month, page + 1)}>التالي</button>
              </div>
            </div>
          )}
        </>
      )}
    </main>
  );
}

function ProductDashboard({ dashboard }: { dashboard?: ProductDashboardAvailability }) {
  const quantities = dashboard?.quantities;
  const targets = dashboard?.target.status === 'verified' ? dashboard.target : undefined;
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4" aria-label="لوحة مبيعات المنتجات">
      <h2 className="text-lg font-bold">لوحة مبيعات المنتجات</h2>
      {quantities?.status === 'verified' ? (
        <>
          <p>إجمالي الوحدات المباعة: <strong>{quantities.units.toLocaleString('ar-EG-u-nu-latn')}</strong></p>
          {quantities.ranking.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <caption className="pb-2 text-start font-medium">أعلى 20 منتجًا حسب الكمية</caption>
                <thead><tr><th scope="col" className="text-start">المنتج</th><th scope="col" className="text-start">الكمية</th></tr></thead>
                <tbody>{quantities.ranking.map(row => (
                  <tr className="border-t" key={row.productId}>
                    <td className="py-2">{row.productName?.trim() || `منتج رقم ${row.productId}`}</td>
                    <td className="py-2">{row.units.toLocaleString('ar-EG-u-nu-latn')}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      ) : <p>الكميات والترتيب غير متاحين من تفاصيل الفواتير المتحقَّق منها.</p>}
      {targets && (
        <section className="space-y-2">
          <h3 className="font-medium">البائعون والتارجت المثبت (20%)</h3>
          <p>{targets.completeEarnedCoverage ? 'إجمالي التارجت المثبت' : 'التارجت المثبت لجزء من الفواتير فقط'}: {currency.format(targets.earnedMinor / 100)} ({targets.verifiedInvoiceCount.toLocaleString('ar-EG-u-nu-latn')} فاتورة)</p>
          {!targets.completeEarnedCoverage && <p>إجمالي التارجت للشهر غير متاح.</p>}
          <ul>{targets.sellers.map((seller, index) => (
            <li className="flex justify-between gap-4 border-t py-1" key={index}>
              <span>{seller.sellerName}</span><span>{currency.format(seller.earnedMinor / 100)}</span>
            </li>
          ))}</ul>
          {targets.paid.status === 'verified' && <p>{targets.paidScope==='earning-cohort'?'المدفوع من استحقاقات فواتير الشهر (كل الفترات حتى الآن)':'المدفوع بالتخصيص الموثَّق'}: {currency.format(targets.paid.paidMinor / 100)}.{targets.paidScope!=='earning-cohort'?' ده مش تأكيد إن كل الصرف متربط.':''}</p>}
          {targets.paidInMonthMinor!==undefined&&<p>الصرف الفعلي لتارجت المنتجات في الشهر: {currency.format(targets.paidInMonthMinor/100)}</p>}
          {targets.availableClaimInMonthMinor!==undefined&&<p>المتاح في حساب تارجت منتجات الشهر (شامل المرحّل): {currency.format(targets.availableClaimInMonthMinor/100)}</p>}
          {(targets.reversedPaidInMonthMinor??0)>0&&<p className="text-warning">صرف مثبت على استحقاق أُلغي لاحقًا: {currency.format((targets.reversedPaidInMonthMinor??0)/100)}؛ يحتاج تسوية.</p>}
          {targets.paid.status === 'review' && <p>تخصيصات الصرف محتاجة مراجعة؛ المدفوع والمتبقي غير متاحين.</p>}
        </section>
      )}
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        {[...(targets ? [] : ['البائع المثبت', 'تارجت البائع (20%)']),
          ...(!targets || targets.paid.status === 'unavailable' ? ['المدفوع المثبت'] : []), 'المتبقي', 'تكلفة الشراء وقت البيع', 'صافي ربح المنتجات'].map(label => {
          const value=label==='المتبقي'?targets?.outstandingMinor:label==='تكلفة الشراء وقت البيع'?targets?.costMinor:label==='صافي ربح المنتجات'?targets?.profitMinor:undefined;
          return <div key={label}><dt>{label}</dt><dd className={value===undefined?'text-muted-foreground':'font-semibold'}>{value===undefined?'غير متاح':currency.format(value/100)}</dd></div>;
        })}
      </dl>
      <p className="text-xs text-muted-foreground">
        نعرض الربح بعد إثبات تكلفة الشراء وقت البيع والتارجت المستحق، والمدفوع بعد ربطه بصرف مثبت. البيانات الناقصة مش محسوبة بصفر.
      </p>
    </section>
  );
}
