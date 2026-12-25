'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useSession } from '@/hooks/useSession';
import { getViewBranchSwitchUiState, subscribeViewBranchSwitchUi } from '@/lib/branch/viewBranchSwitchUi';
import { growthViewScope, matchesGrowthViewScope, type GrowthViewScope } from '@/lib/growth/growthViewScope';
import { BarChart3, RefreshCw, CalendarDays, Link2, Search } from 'lucide-react';

type Counts = { bookings: number; completed: number; noShow: number; cancelled: number; invoiceLinked: number };
type MarketingReport = { status:'disabled'|'unavailable';period:{from:string;through:string;currentMonth?:string} } | {
  status:'available';period:{from:string;through:string;currentMonth?:string};attributed:number;unattributed:number;
  totals:{bookings:number;confirmed:number;cancelled:number;completed:number;invoiceLinked:number};
  groups:{source:string;medium:string;campaign:string;bookings:number;confirmed:number;cancelled:number;completed:number;invoiceLinked:number}[];
};
type Report = { ok: true; marketing?: MarketingReport; branch: {id: number; code: string; name: string}; period: {from: string; through: string; days: number; timeZone: string}; generatedAt: string; totals: Counts; bySource: (Counts & {source:string})[]; byStatus: Record<string,number> };
const labels: Record<string,string> = { online: 'حجز أونلاين', website: 'الموقع (مصدر مسجل)', whatsapp:'واتساب', phone:'مكالمة', walk_in:'زيارة مباشرة', admin:'الإدارة', operations:'التشغيل', other:'أخرى / غير محدد' };
const statusLabels: Record<string,string> = { confirmed:'مؤكد', pending:'قيد الانتظار', completed:'مكتمل', in_service:'قيد التنفيذ', cancelled:'ملغي', no_show:'لم يحضر', expired:'منتهي', unknown:'غير معروف' };
const fmt = (n:number) => n.toLocaleString('ar-EG');
const card = 'rounded-xl border bg-card p-4 shadow-sm';
const idleSwitch = { active: false, label: null };
const getServerSwitchState = () => idleSwitch;

export default function GrowthPage() {
  const session = useSession();
  const switching = useSyncExternalStore(subscribeViewBranchSwitchUi, getViewBranchSwitchUiState, getServerSwitchState);
  const scope = growthViewScope(session.isAuthenticated ? session.user?.UserID : null,
    session.viewBranch ?? session.activeBranch, switching.active || session.loading);
  if (!scope) return <p dir="rtl" role="status" className={card}>جاري تحديد الفرع النشط…</p>;
  // A key change unmounts the previous request and clears its report/error state.
  return <GrowthReport key={scope.key} scope={scope} />;
}

function GrowthReport({ scope }: { scope: GrowthViewScope }) {
  const [days,setDays] = useState(30), [revision,setRevision] = useState(0);
  const [month,setMonth] = useState('');
  const [report,setReport] = useState<Report|null>(null), [busy,setBusy] = useState(true), [error,setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setReport(null); setBusy(true); setError('');
    void (async () => {
      try {
        const response = await fetch('/api/admin/growth?days='+days+(month?'&month='+encodeURIComponent(month):''),{cache:'no-store',signal:controller.signal});
        if (!response.ok) throw new Error(response.status === 403 ? 'لا تملك صلاحية تقارير هذا الفرع.' : 'تعذر تحميل مؤشرات النمو.');
        const body = await response.json();
        if (!matchesGrowthViewScope(scope, body?.branch)) throw new Error('تغير الفرع النشط. حدّث التقرير وحاول مرة أخرى.');
        if (body.ok !== true) throw new Error('تعذر تحميل مؤشرات النمو.');
        if (!controller.signal.aborted) setReport(body);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'تعذر تحميل مؤشرات النمو.');
      } finally { if (!controller.signal.aborted) setBusy(false); }
    })();
    return () => controller.abort();
  },[days,month,revision,scope.branchId,scope.branchCode]);
  return <main dir="rtl" className="mx-auto w-full max-w-7xl space-y-6 pb-8">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="flex items-center gap-2 text-sm font-semibold text-muted-foreground"><BarChart3 className="h-4 w-4" /> GROWTH INTELLIGENCE</p><h1 className="mt-2 text-3xl font-bold">مؤشرات النمو والحجوزات</h1><p className="mt-2 text-sm text-muted-foreground">الفرع النشط · آخر أيام مكتملة بحسب تاريخ موعد الحجز</p></div>
      <div className="flex items-center gap-2"><div className="flex rounded-lg border p-1" aria-label="الفترة">{[7,30,90].map(n=><button key={n} type="button" onClick={()=>setDays(n)} aria-pressed={days===n} className={'rounded px-3 py-2 text-sm '+(days===n?'bg-primary text-primary-foreground':'text-muted-foreground')}>{n} يوم</button>)}</div><button type="button" aria-label="تحديث التقرير" disabled={busy} onClick={()=>setRevision(v=>v+1)} className="rounded-lg border p-3 disabled:opacity-50"><RefreshCw className="h-4 w-4" /></button></div>
    </header>
    {busy && <p role="status" className={card}>جاري تحميل بيانات الحجوزات…</p>}
    {error && <p role="alert" className={card}>{error}</p>}
    {report && <>
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><CalendarDays className="h-4 w-4"/><strong className="text-foreground">{report.branch.name}</strong><span dir="ltr">{report.period.from} – {report.period.through}</span></div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">{([['الحجوزات',report.totals.bookings],['حالة مكتمل',report.totals.completed],['لم يحضر',report.totals.noShow],['ملغي',report.totals.cancelled],['مرتبط بمرجع فاتورة',report.totals.invoiceLinked]] as const).map(([label,value])=><div key={label} className={card}><p className="text-sm text-muted-foreground">{label}</p><p className="mt-3 text-2xl font-bold tabular-nums">{fmt(value)}</p></div>)}</div>
      <div className="grid gap-4 lg:grid-cols-3">
        <section className={card+' lg:col-span-2'}><h2 className="font-bold">الحجوزات حسب المصدر المسجل</h2><p className="mt-2 text-xs text-muted-foreground">المصدر لا يحدد قناة التسويق أو الإعلان الذي أدى للحجز.</p>
        <div className="mt-4 space-y-4">{report.bySource.map(row=><div key={row.source}><div className="flex justify-between gap-2 text-sm"><span>{labels[row.source]??'أخرى'}</span><strong>{fmt(row.bookings)}</strong></div><div className="mt-2 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{width:(report.totals.bookings?row.bookings/report.totals.bookings*100:0)+'%'}}/></div></div>)}</div></section>
        <section className={card}><h2 className="font-bold">حالات الحجوزات الحالية</h2><div className="mt-4 space-y-3">{Object.entries(report.byStatus).map(([status,n])=><div key={status} className="flex justify-between text-sm"><span>{statusLabels[status]??'غير معروف'}</span><strong>{fmt(n)}</strong></div>)}{report.totals.bookings===0&&<p className="text-sm text-muted-foreground">لا توجد حجوزات في الفترة.</p>}</div></section>
      </div>

      <p className="text-xs leading-6 text-muted-foreground">الحالة «مكتمل» ليست إثبات حضور مستقل، ومرجع الفاتورة لا يعني أن الفاتورة مدفوعة أو غير ملغاة. التقرير لا يحسب المبيعات أو عائد التسويق. آخر تحديث: {new Date(report.generatedAt).toLocaleString('ar-EG')}</p>
    </>}
    <MonthlyMarketingSection report={report?.marketing} month={month} onMonthChange={setMonth} busy={busy} hasError={Boolean(error)}/>
    <section className={card}><div className="flex items-center gap-2"><Search className="h-5 w-5"/><h2 className="font-bold">البحث والتسويق</h2></div><p className="mt-2 text-sm text-muted-foreground">المصادر التالية لم تُربط بعد. لا تُعرض قيم صفرية بدلاً من بيانات غير متاحة.</p><div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{['Google Search Console','Google Analytics 4','Bing Webmaster Tools','Google Business Profile'].map(name=><div key={name} className="rounded-lg border p-3"><Link2 className="mb-2 h-4 w-4 text-muted-foreground"/><p className="text-sm font-medium" dir="ltr">{name}</p><p className="mt-1 text-xs text-muted-foreground">غير متصل</p></div>)}</div></section>
  </main>;
}

function MonthlyMarketingSection({report,month,onMonthChange,busy,hasError}:{
  report?:MarketingReport; month:string; onMonthChange:(month:string)=>void; busy:boolean; hasError:boolean;
}) {
  return <section className={card} aria-label="مصادر التسويق حسب الشهر" aria-busy={busy}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-bold">مصادر التسويق حسب الشهر</h2>
      <label className="flex items-center gap-2 text-sm">
        شهر موعد الحجز
        <input type="month" dir="ltr" className="rounded-lg border bg-background px-2 py-1"
          min="2000-01" max={report?.period.currentMonth} value={month || report?.period.from.slice(0,7) || ''}
          onChange={(event)=>onMonthChange(event.target.value)} disabled={busy}/>
      </label>
    </div>
    <p className="mt-2 text-xs leading-6 text-muted-foreground">بحسب تاريخ موعد الحجز، وليس تاريخ التحويل. آخر مصدر تسويقي مسجل؛ لا يمثل إثباتًا مستقلاً لمصدر الزيارة أو المبيعات.</p>
    {report&&<p className="mt-2 text-xs text-muted-foreground" dir="ltr">{report.period.from} – {report.period.through}</p>}
    {report?.status==='available'?<>
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">{([['إجمالي الحجوزات',report.totals.bookings],['بيانات إسناد مسجلة',report.attributed],['غير منسوب',report.unattributed]] as const).map(([label,value])=><div key={label} className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><strong className="mt-2 block text-xl tabular-nums">{fmt(value)}</strong></div>)}</div>
      <div className="mt-4 overflow-x-auto"><table className="w-full text-right text-sm"><thead><tr className="border-b text-xs text-muted-foreground">{['المصدر','الوسيط','الحملة','الحجوزات','مؤكد حاليًا','ملغي','مكتمل','مرجع فاتورة'].map(label=><th key={label} scope="col" className="whitespace-nowrap p-2">{label}</th>)}</tr></thead><tbody>{report.groups.map(row=><tr className="border-b" key={[row.source,row.medium,row.campaign].join('|')}><td className="p-2">{row.source==='unattributed'?'غير منسوب':row.source}</td><td className="p-2">{row.medium==='unknown'?'غير معروف':row.medium}</td><td className="p-2" dir="ltr">{row.campaign==='none'?'—':row.campaign}</td>{[row.bookings,row.confirmed,row.cancelled,row.completed,row.invoiceLinked].map((n,i)=><td key={i} className="p-2 tabular-nums">{fmt(n)}</td>)}</tr>)}</tbody></table></div>
      {report.totals.bookings===0&&<p className="mt-3 text-sm text-muted-foreground">لا توجد حجوزات في هذا الشهر.</p>}
      <p className="mt-3 text-xs leading-6 text-muted-foreground">الإسناد المسجل يشمل الزيارات المباشرة (Direct). البيانات غير المنسوبة تشمل الحجوزات السابقة للتفعيل أو التي لم تحفظ بيانات تسويقية. الحالات المعروضة حالية، وليست عدد أحداث التأكيد. لا يوجد إسناد للإيرادات.</p>
    </>:<p role="status" className="mt-4 rounded-lg border p-3 text-sm text-muted-foreground">{busy?'جاري تحميل مصادر التسويق…':hasError||report?.status==='unavailable'?'بيانات التسويق غير متاحة حاليًا.':'تقرير مصادر التسويق لم يُفعّل بعد.'}</p>}
  </section>;
}
