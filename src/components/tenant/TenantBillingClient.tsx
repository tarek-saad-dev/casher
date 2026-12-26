'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, CalendarDays, CheckCircle2, LayoutGrid, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { platformFetch } from '@/components/platform/platformFetch';
import { appManagerLabel } from '@/platform/apps/selfServiceAppManager';
import { describeBillingWorkspace } from '@/platform/commercial/billingWorkspace';
import type { SubscriptionEvaluation } from '@/platform/commercial/types';
import ModularDraftClient from './ModularDraftClient';

type RequestRow = {
  requestId: string; requestedPlanCode: string; billingCycle: 'monthly' | 'annual';
  quotedAmountEgp: number; status: string; createdAt: string;
};
type BillingPayload = {
  subscription: {
    planCode: string; status: string; revision: number;
    trialStartedAt: string | null; trialEndsAt: string | null; currentPeriodEndsAt: string | null;
  };
  access: SubscriptionEvaluation; evaluatedAt: string; installedApps: string[];
  requests: RequestRow[];
  commercialModel: 'modular_transition';
  newPaidRequestsEnabled: false;
  paymentMode: 'no_checkout';
  protectedTenant: boolean;
};

function money(value: number): string {
  return new Intl.NumberFormat('ar-EG-u-nu-latn', { maximumFractionDigits: 2 }).format(value) + ' ج.م';
}
function date(value: string | null): string {
  if (!value || !Number.isFinite(Date.parse(value))) return 'غير محدد';
  return new Date(value).toLocaleDateString('ar-EG-u-nu-latn', {timeZone:'Africa/Cairo', day:'numeric',month:'long',year:'numeric'});
}
const STATUS: Record<string, string> = {
  pending: 'بانتظار مراجعة الفريق', contacted: 'تم التواصل', rejected: 'مرفوض',
};
const panel = 'rounded-2xl border border-border bg-card p-5 sm:p-6';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-bold text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary';

export default function TenantBillingClient() {
  const [data, setData] = useState<BillingPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => {setError(null);setLoading(true);setAttempt(n=>n+1);},[]);
  useEffect(() => {
    const controller = new AbortController();
    platformFetch<BillingPayload>('/api/tenant/billing', {signal:controller.signal})
      .then(payload => {
        if(controller.signal.aborted)return;
        if (!payload.access || !Array.isArray(payload.installedApps) || payload.paymentMode !== 'no_checkout' || payload.newPaidRequestsEnabled !== false)
          throw new Error('تعذر التحقق من حالة الاشتراك.');
        setData(payload);
      })
      .catch((e: Error) => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);
  const current = data?.subscription;
  const view = data && describeBillingWorkspace(data.access,data.evaluatedAt,data.subscription.trialStartedAt);
  return <main dir="rtl" className="mx-auto max-w-5xl space-y-5 px-4 py-6 text-foreground sm:px-7 sm:py-8">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><Link href="/admin/tenant" className="text-xs font-bold text-muted-foreground hover:underline">إعدادات المنشأة</Link>
        <h1 className="mt-2 text-2xl font-black sm:text-3xl">الاشتراك والتكلفة</h1>
        <p className="mt-2 text-sm leading-7 text-muted-foreground">تابع حالة اشتراكك، تطبيقاتك الشغالة، واختياراتك للمرحلة الجاية.</p></div>
      <button type="button" disabled={loading} onClick={reload} className={button+' disabled:opacity-50'}><RefreshCw className="h-4 w-4"/> تحديث حالة الاشتراك</button>
    </header>
    {error && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive-soft p-4 text-sm text-destructive">
      <AlertCircle className="h-5 w-5 shrink-0"/> <span className="min-w-0 flex-1">{error}</span>
      <button type="button" className={button} onClick={reload}>إعادة المحاولة</button>
    </div>}
    {loading && <div role="status" className={panel+' flex items-center gap-2 text-muted-foreground'}><Loader2 className="h-5 w-5 animate-spin" /> جاري تحميل الاشتراك…</div>}
    {data && current && view && <>
      <section className="rounded-2xl border border-border bg-brand-soft p-5 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-brand">حالة الاشتراك الفعلية</h2>
          <span className={'inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-bold '+(view.tone==='allowed'?'bg-success-soft text-success':view.tone==='warning'?'bg-warning-soft text-warning':'bg-destructive-soft text-destructive')}><ShieldCheck className="h-4 w-4"/>{data.access.allowed?'الوصول متاح':'الوصول غير متاح'}</span>
        </div>
        {(loading||error)&&<p role="status" className="mt-3 rounded-lg bg-warning-soft p-2 text-xs text-warning">بيانات آخر تقييم؛ الحالة الحالية لم يتم التحقق منها بعد.</p>}
        <p className="mt-3 text-2xl font-black">{view.title}</p>
        {view.remainingDays!==null&&<p className="mt-2 text-sm font-bold">{view.remainingDays===0?'مفيش أيام متبقية':view.remainingDays+' يوم متبقي'}</p>}
        {view.trialProgress!==null&&<div role="progressbar" aria-label="المدة المنقضية من التجربة" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.trialProgress} className="mt-4 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{width:view.trialProgress+'%'}}/></div>}
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {current.trialEndsAt&&<div className={panel}><p className="text-xs text-muted-foreground">نهاية التجربة</p><p className="mt-1 text-sm font-bold">{date(current.trialEndsAt)}</p></div>}
          {current.currentPeriodEndsAt&&<div className={panel}><p className="text-xs text-muted-foreground">نهاية الفترة المسجلة</p><p className="mt-1 text-sm font-bold">{date(current.currentPeriodEndsAt)}</p></div>}
          {data.access.accessEndsAt&&data.access.reason!=='TRIAL_VALID'&&data.access.reason!=='TRIAL_EXPIRED'&&data.access.reason!=='ACTIVE'&&<div className={panel}><p className="text-xs text-muted-foreground">نهاية مهلة الوصول</p><p className="mt-1 text-sm font-bold">{date(data.access.accessEndsAt)}</p></div>}
        </div>
        {!data.access.allowed&&<p className="mt-4 text-sm leading-7 text-muted-foreground">بيانات الاشتراك واختياراتك للتسعير تظل متاحة. تواصل مع فريق DRVO لإعادة تفعيل الخدمة.</p>}
        {data.protectedTenant&&<p className="mt-4 text-sm leading-7 text-muted-foreground">حساب CUT الأساسي محمي من تغييرات الاشتراك.</p>}
        <p className="mt-4 text-xs text-muted-foreground">آخر تقييم: {date(data.evaluatedAt)} · رمز النظام السابق: {current.planCode} (ليس عرض سعر)</p>
      </section>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="flex items-center gap-2 text-lg font-black"><LayoutGrid className="h-5 w-5 text-brand"/> التطبيقات المثبتة</h2>
          <span className="rounded-lg bg-muted px-3 py-1 text-sm font-bold">{data.installedApps.length} تطبيق</span></div>
        <p className="mt-2 text-sm leading-7 text-muted-foreground">دي التطبيقات المثبتة فعليًا في حسابك، وليست اختيارات مسودة أو رسومًا مستحقة.</p>
        {data.installedApps.length?<div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{data.installedApps.map(code=><div key={code} className="flex items-center gap-2 rounded-xl border border-border p-3 text-sm font-bold"><CheckCircle2 className="h-4 w-4 shrink-0 text-brand"/>{appManagerLabel(code)}</div>)}</div>:<p className="mt-3 text-sm text-muted-foreground">لا توجد تطبيقات مثبتة.</p>}
        {view.mayManageApps&&!data.protectedTenant&&!loading&&!error?<Link href="/admin/apps" className={button+' mt-4'}>إدارة تطبيقاتي <ArrowLeft className="h-4 w-4"/></Link>:<p className="mt-4 text-sm text-muted-foreground">{data.protectedTenant?'إدارة تطبيقات الحساب الأساسي تتم بواسطة المنصة.':'إدارة التطبيقات التشغيلية تتطلب وصولًا ساريًا.'}</p>}
      </section>
      <section className={panel}><h2 className="text-lg font-black">التكلفة والتجديد</h2><p className="mt-2 text-sm leading-7 text-muted-foreground">التسعير حسب التطبيقات والفروع ما زال قيد الاعتماد. لا يوجد مبلغ جديد معتمد أو دفع إلكتروني أو تجديد تلقائي من هذه الصفحة. تقدر تجهز اختياراتك وتطلب مراجعة السعر.</p></section>
      <ModularDraftClient />
      <section className={panel+' space-y-3'}>
        <h2 className="flex items-center gap-2 font-bold"><CalendarDays className="h-5 w-5 text-brand" /> الطلبات السابقة (النظام القديم)</h2>
        {!data.requests.length ? <p className="text-sm text-muted-foreground">لا توجد طلبات سابقة.</p> :
          <div className="space-y-2">{data.requests.map(r=><div key={r.requestId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border p-3 text-sm">
            <div><p className="font-bold">طلب سابق: {r.requestedPlanCode} · {r.billingCycle==='annual'?'سنوي':'شهري'}</p><p className="mt-1 text-xs text-muted-foreground">عرض سابق: {money(r.quotedAmountEgp)} · {date(r.createdAt)}</p></div>
            <span className="rounded-lg bg-muted px-2 py-1 text-xs text-foreground">{STATUS[r.status]??r.status}</span>
          </div>)}</div>}
        <p className="text-xs leading-6 text-muted-foreground">طلبات الاشتراك القديمة لا تعتبر إثبات دفع.</p>
      </section>
    </>}
  </main>;
}
