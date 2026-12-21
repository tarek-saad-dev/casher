'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2, ChevronLeft, CircleAlert, LayoutGrid, Loader2, RefreshCw, Rocket, Store, Wallet } from 'lucide-react';
import { useSession } from '@/hooks/useSession';
import { usePermissions } from '@/components/providers/PermissionsProvider';
import { getHomeAction, getHomeApps, type HomeJourney } from '@/platform/onboarding/smartHome';

type Snapshot = { journey: HomeJourney; apps: string[] };
const panel = 'rounded-2xl border border-border bg-card p-5 sm:p-6';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 text-sm font-bold text-primary-foreground hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring';
const secondary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-bold text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';

async function readJson(path: string, signal: AbortSignal) {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', signal });
  const body = await response.json();
  if (!response.ok || !body.ok) throw new Error('تعذر تحميل مساحة العمل. حاول مرة تانية.');
  return body;
}

export default function SmartHome() {
  const session = useSession();
  const permissions = usePermissions();
  const [result, setResult] = useState<{ key: string; snapshot: Snapshot } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [reload, setReload] = useState(0);
  const request = useRef<AbortController | null>(null);
  // Never display a previously loaded tenant or branch snapshot after switching.
  const key = session.user && session.activeBranch
    ? [session.user.TenantId ?? '', session.user.UserID, session.activeBranch.branchId].join(':') : '';
  const refresh = useCallback(() => {
    request.current?.abort(); setResult(null); setFailure(null); setReload(n => n + 1);
    void session.refresh();
  }, [session.refresh]);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    request.current = controller;
    Promise.all([
      readJson('/api/tenant/onboarding', controller.signal),
      readJson('/api/tenant/onboarding/operating', controller.signal),
    ]).then(([setup, operating]) => {
      if (controller.signal.aborted) return;
      if (!setup.journey || !Array.isArray(setup.journey.steps) || !Array.isArray(operating.apps))
        throw new Error('تعذر قراءة بيانات مساحة العمل.');
      setResult({ key, snapshot: { journey: setup.journey, apps: operating.apps } });
      setFailure(null);
    }).catch(() => {
      if (!controller.signal.aborted) setFailure({ key, message: 'تعذر تحميل مساحة العمل. حدّث الصفحة وحاول مرة تانية.' });
    });
    return () => controller.abort();
  }, [key, reload]);

  const snapshot = key && result?.key === key ? result.snapshot : null;
  const error = key && failure?.key === key ? failure.message : !session.loading && !key ? 'تعذر تحميل جلسة المنشأة.' : null;
  return <main dir="rtl" className="min-h-0 flex-1 overflow-y-auto bg-background text-foreground">
    <div className="mx-auto max-w-6xl space-y-5 px-4 pb-10 pt-5 sm:px-7 sm:pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><div className="text-xs font-bold text-brand">DRVO<span className="text-primary">ERP</span> · مساحة عملك</div><h1 className="mt-1 text-2xl font-black sm:text-3xl">أهلاً بيك في {snapshot?.journey.tenantName || 'مساحة عملك'}</h1></div>
        <button type="button" className="inline-flex min-h-11 items-center gap-2 px-2 text-xs font-bold text-muted-foreground hover:text-foreground" onClick={refresh}><RefreshCw className="h-4 w-4"/> تحديث البيانات</button>
      </div>
      {error ? <div role="alert" className={panel}><p className="text-sm text-destructive">{error}</p><button type="button" className={'mt-4 '+secondary} onClick={refresh}>إعادة المحاولة</button></div>
      : !snapshot || permissions.loading ? <div role="status" className={panel}><Loader2 className="me-2 inline h-5 w-5 animate-spin"/> جاري تحميل مساحة عملك…</div>
      : <HomeContent snapshot={snapshot} operational={{ loading: session.loading || !!session.error, stale: session.stale || session.needsRollover, hasActiveDay: session.hasActiveDay, hasActiveShift: session.hasActiveShift }} canSeePage={permissions.canSeePage}/>}
    </div>
  </main>;
}

function HomeContent({snapshot,operational,canSeePage}:{snapshot:Snapshot;operational:Parameters<typeof getHomeAction>[2];canSeePage:(href:string)=>boolean}) {
  const { journey, apps } = snapshot;
  const action = getHomeAction(journey, apps, operational, canSeePage);
  const available = getHomeApps(apps, canSeePage);
  const liveUnknown = operational.loading || operational.stale;
  return <>
    <section className="rounded-2xl border border-border bg-brand-soft p-5 sm:p-8">
      <div className="flex items-center gap-2 text-xs font-bold text-brand"><Rocket className="h-5 w-5"/> خطوتك التالية</div>
      <h2 className="mt-3 text-xl font-black sm:text-3xl">{action.title}</h2>
      <p className="mt-2 max-w-xl text-sm leading-7 text-muted-foreground">{action.description}</p>
      <Link href={action.href} className={'mt-5 '+primary}>متابعة <ArrowLeft className="h-4 w-4"/></Link>
    </section>
    <div className="grid gap-4 sm:grid-cols-3">
      <section className={panel}><div className="flex items-center gap-2 text-sm font-bold"><Store className="h-5 w-5 text-brand"/> الفرع الحالي</div><div className="mt-3 break-words text-xl font-black">{journey.branchName}</div><p className="mt-2 text-xs text-muted-foreground">بيانات التجهيز الخاصة بالفرع</p></section>
      <section className={panel}><div className="flex items-center gap-2 text-sm font-bold"><CheckCircle2 className="h-5 w-5 text-brand"/> التجهيز الأساسي</div><div className="mt-3 text-2xl font-black tabular-nums">{journey.progressPercent}%</div><div role="progressbar" aria-label="اكتمال التجهيز الأساسي" aria-valuenow={journey.progressPercent} aria-valuemin={0} aria-valuemax={100} className="mt-3 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary" style={{width:journey.progressPercent+'%'}}/></div><p className="mt-2 text-xs text-muted-foreground">{journey.completeCount} من {journey.totalCount} خطوات</p></section>
      <section className={panel}><div className="flex items-center gap-2 text-sm font-bold"><Wallet className="h-5 w-5 text-brand"/> حالة التشغيل</div><div className="mt-3 space-y-2 text-sm">{liveUnknown?<p className="rounded-lg bg-warning-soft p-2 text-warning"><CircleAlert className="me-1 inline h-4 w-4"/> تحتاج تحديث</p>:<><p>{operational.hasActiveDay?'يوم العمل مفتوح':'يوم العمل غير مفتوح'}</p><p>{operational.hasActiveShift?'ورديتك مفتوحة':'ورديتك غير مفتوحة هنا'}</p></>}</div><Link href="/setup/launch" className="mt-3 inline-block text-xs font-bold text-primary">مراجعة التشغيل</Link></section>
    </div>
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="flex items-center gap-2 font-black"><LayoutGrid className="h-5 w-5 text-brand"/> تطبيقاتك المتاحة</h2><Link href="/setup/operating" className="text-xs font-bold text-primary">إعدادات التشغيل</Link></div>
      {available.length?<div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{available.map(app=><Link key={app.code} href={app.href} className="flex min-h-20 items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 transition-colors hover:bg-muted"><div className="min-w-0"><h3 className="font-bold">{app.title}</h3><p className="mt-1 text-xs leading-6 text-muted-foreground">{app.description}</p></div><ChevronLeft className="h-5 w-5 shrink-0 text-primary"/></Link>)}</div>:<p className="mt-3 text-sm text-muted-foreground">لا توجد تطبيقات متاحة وفق صلاحيات حسابك الحالية.</p>}
    </section>
    <section className={panel}><h2 className="font-black">رحلة التجهيز</h2><div className="mt-3 grid gap-2 sm:grid-cols-2">{journey.steps.filter(step=>['branch','services','team','launch'].includes(step.id)).map(step=><Link key={step.id} href={step.href} className="flex items-center justify-between gap-3 rounded-xl border border-border p-3 text-sm hover:bg-muted"><span className="font-bold">{step.label}</span><span className={'rounded-md px-2 py-1 text-xs '+(step.complete?'bg-success-soft text-success':'bg-warning-soft text-warning')}>{step.complete?'مكتمل':'متبقي'}</span></Link>)}</div><div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs font-bold text-primary"><Link href="/setup/identity" className="inline-flex min-h-11 items-center hover:underline">هوية المنشأة</Link><Link href="/setup/training" className="inline-flex min-h-11 items-center hover:underline">مساحة التدريب</Link><Link href="/setup" className="inline-flex min-h-11 items-center hover:underline">كل خطوات التجهيز</Link></div></section>
    {journey.firstSaleStatus && journey.firstSaleStatus !== 'not_applicable' && <section className={panel}><h2 className="font-black">أول عملية بيع</h2><p className="mt-2 text-sm text-muted-foreground">{journey.firstSaleStatus === 'done' ? 'تم تسجيل فاتورة حقيقية في المنشأة.' : 'لسه مفيش فاتورة حقيقية مسجلة. التدريب لا يدخل في المؤشر.'}</p>{journey.firstSaleStatus === 'done' && journey.firstSaleCount != null && <p className="mt-3 text-xl font-black tabular-nums">{journey.firstSaleCount} فاتورة على مستوى المنشأة</p>}</section>}
  </>;
}
