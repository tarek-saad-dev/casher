'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

type Report = {
  days: number;
  orders: { total: number; done: number; open: number; lost: number; revenue: number; withCustomer: number };
  branches: Array<{ branchId: number | null; name: string; orders: number; revenue: number }>;
  topProducts: Array<{ proId: number; name: string; qty: number; revenue: number }>;
  salon: null | { visits: number; visitProducts: number; boughtAfterVisit: number; trialsRequested: number; trialsTried: number; boughtAfterTry: number };
};
const egp = (n: number) => `${new Intl.NumberFormat('ar-EG-u-nu-latn').format(Math.round(n))} ج`;
const DAYS = [7, 30, 90];

/** «التقرير»: online orders and money, by branch and product, and whether the salon link sells. Read only. */
export default function ReportTab() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Report | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const d = await (await fetch(`/api/admin/commerce/report?days=${days}`, { cache: 'no-store' })).json();
        if (!live) return;
        if (d.ok) setData(d.report); else setErr(d.error || 'مقدرناش نطلع التقرير');
      } catch { if (live) setErr('مشكلة في الاتصال'); }
    })();
    return () => { live = false; };
  }, [days]);

  return (
    <div className="space-y-4 text-foreground">
      <div className="flex gap-2" role="group" aria-label="المدة">
        {DAYS.map((d) => (
          <button key={d} type="button" aria-pressed={days === d} onClick={() => { if (d !== days) { setData(null); setErr(''); setDays(d); } }}
            className={`min-h-9 rounded-full border px-3 text-sm ${days === d ? 'border-primary bg-primary text-primary-foreground font-bold' : 'border-border text-foreground'}`}>
            آخر {d} يوم
          </button>
        ))}
      </div>
      {err && <p className="text-sm text-foreground">{err}</p>}
      {!data ? (!err && <Loader2 className="mx-auto h-6 w-6 animate-spin text-foreground" />) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="فلوس الطلبات اللي اتسلمت" value={egp(data.orders.revenue)} />
            <Stat label="طلبات اتسلمت" value={`${data.orders.done} من ${data.orders.total}`} />
            <Stat label="مستنية" value={String(data.orders.open)} />
            <Stat label="اتلغت" value={String(data.orders.lost)} />
          </div>
          <p className="text-sm text-muted-foreground">{data.orders.withCustomer} من الطلبات اللي اتسلمت اتقفلت على فاتورة باسم العميل، فخدت كوينز CUT CLUB.</p>
          <section>
            <h3 className="mb-2 text-sm font-bold">حسب الفرع</h3>
            {data.branches.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {data.branches.map((b) => <Line key={String(b.branchId)} a={b.name} b={`${b.orders} طلب`} c={egp(b.revenue)} />)}
              </ul>
            ) : <p className="text-sm text-muted-foreground">لسه مفيش طلبات اتسلمت في المدة دي.</p>}
          </section>
          <section>
            <h3 className="mb-2 text-sm font-bold">أكتر المنتجات مبيعًا أونلاين</h3>
            {data.topProducts.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {data.topProducts.map((p) => <Line key={p.proId} a={p.name} b={`${p.qty} قطعة`} c={egp(p.revenue)} />)}
              </ul>
            ) : <p className="text-sm text-muted-foreground">لسه مفيش.</p>}
          </section>
          {data.salon && (
            <section>
              <h3 className="mb-2 text-sm font-bold">الصالون والمتجر</h3>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                <Stat label="زيارات اتسجل فيها منتجات الحلاق" value={String(data.salon.visits)} />
                <Stat label="منتجات استخدمها الحلاق" value={String(data.salon.visitProducts)} />
                <Stat label="اشتراها العميل بعدها" value={String(data.salon.boughtAfterVisit)} />
                <Stat label="طلبات تجربة" value={String(data.salon.trialsRequested)} />
                <Stat label="اتجربت في الصالون" value={String(data.salon.trialsTried)} />
                <Stat label="اشتراها بعد التجربة" value={String(data.salon.boughtAfterTry)} />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">«اشتراها» يعني فاتورة بيع للعميل نفسه فيها المنتج، في أي فرع، من يوم الزيارة أو التجربة.</p>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 text-lg font-bold tabular-nums text-foreground">{value}</p></div>;
}
function Line({ a, b, c }: { a: string; b: string; c: string }) {
  return <li className="flex items-center justify-between gap-3 px-3 py-2 text-sm"><span className="flex-1 font-medium">{a}</span><span className="text-muted-foreground tabular-nums">{b}</span><span className="w-24 text-end font-bold tabular-nums">{c}</span></li>;
}
