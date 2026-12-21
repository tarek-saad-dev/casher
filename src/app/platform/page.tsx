'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Building2, RefreshCw, Search } from 'lucide-react';
import { platformFetch, SUBSCRIPTION_STATUS_LABELS } from '@/components/platform/platformFetch';
import type { TenantSummary } from '@/platform/onboarding/types';
import { directoryStats, filterTenantDirectory, directoryPage, type TenantFilter } from '@/platform/onboarding/operatorDirectory';

const labels:Record<TenantFilter,string>={all:'كل المنشآت',...{
  trial:'تجريبي',active:'نشط',past_due:'متأخر السداد',suspended:'موقوف',cancelled:'ملغي',none:'بدون اشتراك',other:'حالة أخرى'
}};
const industryLabel=(v:string|null)=>v==='salon'?'صالون':v==='supermarket'?'سوبر ماركت':v??'غير محدد';
const control='min-h-11 rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-primary';
const button='inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border px-3 py-2 text-sm font-semibold hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50';

export default function PlatformTenantsPage() {
  const [tenants,setTenants]=useState<TenantSummary[]|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [loading,setLoading]=useState(true);
  const [refresh,setRefresh]=useState(0);
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState<TenantFilter>('all');
  const [industry,setIndustry]=useState('all');
  const [page,setPage]=useState(1);
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);setError(null);setTenants(null);
    platformFetch<{tenants:TenantSummary[]}>('/api/admin/platform/tenants',{signal:controller.signal})
      .then(r=>{if(!controller.signal.aborted){if(!Array.isArray(r.tenants))throw Error('تعذر التحقق من قائمة المنشآت');setTenants(r.tenants);}})
      .catch(()=>{if(!controller.signal.aborted)setError('تعذر تحميل المنشآت. حاول مرة أخرى أو تحقق من صلاحيتك.');})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[refresh]);
  const stats=useMemo(()=>directoryStats(tenants??[]),[tenants]);
  const industries=useMemo(()=>[...new Set((tenants??[]).map(t=>t.industryPackCode??'none'))].sort(),[tenants]);
  const rows=useMemo(()=>filterTenantDirectory(tenants??[],query,filter,industry),[tenants,query,filter,industry]);
  const result=directoryPage(rows,page);
  const selectFilter=(v:TenantFilter)=>{setFilter(v);setPage(1);};
  return <section dir="rtl" className="space-y-5 text-foreground">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="text-xs font-bold text-brand">DRVOERP · Platform</p><h2 className="mt-1 text-2xl font-black">دليل المنشآت</h2>
        <p className="mt-2 text-sm text-muted-foreground">تابع حسابات المنشآت وانتقل لإدارة كل منشأة بشكل مستقل.</p></div>
      <button type="button" className={button} disabled={loading} aria-label="تحديث القائمة" title="تحديث القائمة" onClick={()=>{setPage(1);setRefresh(x=>x+1)}}><RefreshCw className="h-4 w-4"/></button>
    </header>
    {loading&&<p role="status" className="rounded-xl border border-border p-4 text-sm text-muted-foreground">جاري تحميل المنشآت…</p>}
    {error&&<div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive-soft p-4 text-sm text-destructive">{error}<button className={button} onClick={()=>setRefresh(x=>x+1)}>إعادة المحاولة</button></div>}
    {tenants&&<>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(['all','trial','active','past_due'] as const).map(key=><button key={key} type="button" aria-pressed={filter===key} onClick={()=>selectFilter(key)} className={'rounded-2xl border p-4 text-start '+(filter===key?'border-primary bg-brand-soft':'border-border bg-card')}>
          <span className="block text-xs text-muted-foreground">{labels[key]}</span><span className="mt-2 block text-2xl font-black tabular-nums">{stats[key]}</span></button>)}
      </div>
      <details className="text-xs leading-6 text-muted-foreground"><summary className="min-h-11 cursor-pointer py-2 font-semibold">كيف تُحسب هذه الأعداد؟</summary><p>الأعداد حسب حالة الاشتراك المسجلة، وليست إثبات دفع أو تأكيد صلاحية الوصول. لمعرفة الوصول الفعلي افتح تفاصيل المنشأة.</p></details>
      <div className="grid gap-2 rounded-2xl border border-border bg-card p-3 sm:grid-cols-3">
        <div className="space-y-1"><label htmlFor="operator-tenant-query" className="block text-xs font-semibold">بحث بالاسم أو الكود</label><span className="relative block"><Search className="pointer-events-none absolute end-3 top-3 h-4 w-4 text-muted-foreground"/><input id="operator-tenant-query" value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}} className={control+' w-full pe-9'} placeholder="ابحث عن منشأة"/></span></div>
        <div className="space-y-1 min-w-0"><label htmlFor="operator-tenant-status" className="block text-xs font-semibold">حالة الاشتراك المسجلة</label><select id="operator-tenant-status" value={filter} onChange={e=>selectFilter(e.target.value as TenantFilter)} className={control+' w-full'}>{Object.entries(labels).map(([k,v])=><option value={k} key={k}>{v} ({stats[k as TenantFilter]})</option>)}</select></div>
        <div className="space-y-1 min-w-0"><label htmlFor="operator-tenant-industry" className="block text-xs font-semibold">النشاط</label><select id="operator-tenant-industry" value={industry} onChange={e=>{setIndustry(e.target.value);setPage(1)}} className={control+' w-full'}><option value="all">كل الأنشطة</option>{industries.map(v=><option key={v} value={v}>{industryLabel(v==='none'?null:v)}</option>)}</select></div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground"><span>النتائج: {rows.length} من {tenants.length}</span>{(query||industry!=='all'||filter!=='all')&&<button type="button" className={button} onClick={()=>{setQuery('');setIndustry('all');selectFilter('all')}}>مسح الفلاتر</button>}</div>
      {!rows.length?<div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">لا توجد منشآت مطابقة.</div>:<div className="space-y-2">
        {result.items.map(t=><article key={t.tenantId} className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] sm:items-center">
          <div className="flex min-w-0 items-start gap-3"><div className="rounded-lg bg-brand-soft p-2 text-brand"><Building2 className="h-5 w-5"/></div><div className="min-w-0"><Link href={'/platform/tenants/'+encodeURIComponent(t.tenantId)} className="break-words font-bold text-primary hover:underline">{t.name}</Link><p className="break-all text-xs text-muted-foreground" dir="ltr">{t.code}</p>{t.code==='CASHER_BOOT'&&<span className="mt-1 inline-block rounded-md bg-warning-soft px-2 py-1 text-xs text-warning">حساب التشغيل المحمي</span>}</div></div>
          <div className="space-y-1 text-sm"><p>{industryLabel(t.industryPackCode)} · {t.subscriptionStatus?SUBSCRIPTION_STATUS_LABELS[t.subscriptionStatus]??'حالة أخرى':'بدون اشتراك'}</p><p className="text-xs text-muted-foreground">{t.locationCount} فرع · {t.userCount} مستخدم</p></div>
          <Link href={'/platform/tenants/'+encodeURIComponent(t.tenantId)} aria-label={'تفاصيل '+t.name} className="inline-flex min-h-11 items-center gap-1 px-2 text-sm font-semibold text-primary hover:underline">التفاصيل <ArrowLeft className="h-4 w-4"/></Link>
        </article>)}
      </div>}
      {result.totalPages>1&&<nav aria-label="صفحات المنشآت" className="flex items-center justify-between gap-2"><button className={button} disabled={result.current===1} onClick={()=>setPage(result.current-1)}>السابق</button><span className="text-sm">صفحة {result.current} من {result.totalPages}</span><button className={button} disabled={result.current===result.totalPages} onClick={()=>setPage(result.current+1)}>التالي</button></nav>}
    </>}
  </section>;
}
