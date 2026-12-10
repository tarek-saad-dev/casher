'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, AlertCircle } from 'lucide-react';
import { platformFetch } from '@/components/platform/platformFetch';
import { appManagerLabel } from '@/platform/apps/selfServiceAppManager';

type Cycle = 'monthly'|'annual';
type Choice = {code:string;group:'required'|'recommended'|'optional';selectable:boolean};
type DraftData = {
  mode:'draft_only';canCharge:false;canActivate:false;changesInstalledApps:false;changesSubscription:false;
  industry:string;catalog:{code:string;status:'draft';version:1};
  options:Choice[];
  draft:null|{draftId:string;apps:string[];branches:number;billingCycle:Cycle;revision:number;updatedAt:string};
  protectedTenant:boolean;
  paid?:false;subscriptionChanged?:false;installedAppsChanged?:false;
};
const groupNames={required:'أساسي',recommended:'موصى به',optional:'اختياري'};

export default function ModularDraftClient() {
  const [data,setData]=useState<DraftData|null>(null);
  const [apps,setApps]=useState<string[]>([]);
  const [branches,setBranches]=useState(1);
  const [cycle,setCycle]=useState<Cycle>('monthly');
  const [inquiries,setInquiries]=useState<Array<{requestId:string;draftId:string;draftRevision:number;status:string;createdAt:string}>>([]);
  const [requesting,setRequesting]=useState(false);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [note,setNote]=useState<string|null>(null);
  const [inquiryError,setInquiryError]=useState<string|null>(null);
  const [inquiriesLoaded,setInquiriesLoaded]=useState(false);
  const [conflict,setConflict]=useState(false);
  const mutation=useRef(false);

  const apply = useCallback((response:DraftData) => {
    if (response.mode!=='draft_only'||response.canCharge!==false||response.canActivate!==false||response.changesInstalledApps!==false||response.changesSubscription!==false) {
      throw new Error('حالة المسودة غير متوقعة');
    }
    setData(response);
    setConflict(false);
    setApps(response.draft?.apps ?? response.options.filter(x=>x.group==='required'&&x.selectable).map(x=>x.code));
    setBranches(response.draft?.branches ?? 1);
    setCycle(response.draft?.billingCycle ?? 'monthly');
  },[]);
  const load=useCallback(async()=>{
    const response=await platformFetch<DraftData>('/api/tenant/modular-draft');
    apply(response);
  },[apply]);
  useEffect(()=>{
    let active=true;
    platformFetch<DraftData>('/api/tenant/modular-draft')
      .then(response=>{if(active)apply(response);})
      .catch((e:Error)=>{if(active)setError(e.message);})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[apply]);

  const loadInquiries=useCallback(async()=>{
    setInquiryError(null);
    try {
      const response=await platformFetch<{mode:'inquiry_only';canCheckout:false;requests:typeof inquiries}>('/api/tenant/modular-quote-inquiries');
      if(response.mode!=='inquiry_only'||response.canCheckout!==false||!Array.isArray(response.requests))throw Error('تعذر التحقق من سجل الطلبات');
      setInquiries(response.requests);setInquiriesLoaded(true);
    }catch(e){setInquiriesLoaded(false);setInquiryError(e instanceof Error?e.message:'تعذر تحميل سجل الطلبات');}
  },[]);
  useEffect(()=>{void loadInquiries();},[loadInquiries]);
  const requestPricing=async()=>{
    if(!data?.draft||data.protectedTenant||mutation.current||hasUnsavedEdits||conflict||!inquiriesLoaded||existingInquiry)return;
    mutation.current=true;
    setRequesting(true);setError(null);setNote(null);
    try{
      const result=await platformFetch<{requestId:string;draftId:string;draftRevision:number;status:string;createdAt:string;paid:false;canCheckout:false;orderCreated:false}>(
        '/api/tenant/modular-quote-inquiries',{
          method:'POST',body:JSON.stringify({expectedDraftRevision:data.draft.revision}),
        });
      if(result.paid!==false||result.canCheckout!==false||result.orderCreated!==false)
        throw Error('حالة الطلب غير متوقعة');
      setInquiries(old=>[result,...old.filter(x=>x.requestId!==result.requestId)]);
      setNote('تم تسجيل طلب مراجعة السعر. ده مش فاتورة أو طلب شراء.');
      await loadInquiries();
    }catch(e){const msg=e instanceof Error?e.message:'تعذر إرسال الطلب';setError(msg);if(msg.includes('REVISION_CONFLICT'))setConflict(true);}
    finally{mutation.current=false;setRequesting(false);}
  };
  const hasUnsavedEdits=!!data?.draft && (
    JSON.stringify([...apps].sort())!==JSON.stringify([...data.draft.apps].sort()) ||
    branches!==data.draft.branches || cycle!==data.draft.billingCycle
  );
  const existingInquiry=!!data?.draft && inquiries.some(r=>r.draftId===data.draft?.draftId&&r.draftRevision===data.draft?.revision);
  const save=async()=>{
    if (!data||data.protectedTenant||mutation.current||conflict||(data.draft&&!hasUnsavedEdits)) return;
    mutation.current=true;
    setSaving(true);setError(null);setNote(null);
    try {
      const result=await platformFetch<DraftData>('/api/tenant/modular-draft',{
        method:'PUT',body:JSON.stringify({
          apps,branches,billingCycle:cycle,expectedRevision:data.draft?.revision ?? null,
        }),
      });
      if (result.paid!==false||result.subscriptionChanged!==false||
          result.installedAppsChanged!==false) throw new Error('حالة الحفظ غير متوقعة');
      apply(result);
      setNote('اتحفظت اختياراتك كمسودة فقط. مفيش دفع أو تغيير للتطبيقات الشغالة.');
    } catch(e){
      const msg=e instanceof Error?e.message:'تعذر حفظ المسودة';
      setError(msg);if(msg.includes('REVISION_CONFLICT'))setConflict(true);
    }finally{mutation.current=false;setSaving(false);}
  };

  return <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
    <div className="space-y-2">
      <h2 className="text-lg font-bold">جهّز اختيارات التطبيقات</h2>
      <p className="text-sm leading-7 text-muted-foreground">
        اختار التطبيقات وعدد الفروع اللي ممكن تحتاجهم. دي مسودة للتخطيط بس؛ الحفظ مش بيثبت تطبيق،
        ولا يغيّر اشتراكك أو يطلب منك فلوس. الأسعار النهائية لسه ما اتعتمدتش.
      </p>
    </div>
    {loading&&<p role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin"/> جاري تحميل الاختيارات…</p>}
    {error&&<div role="alert" className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive-soft p-3 text-sm text-destructive">
      <AlertCircle className="h-4 w-4 shrink-0"/><span>{error}</span>
      {(!data||conflict)&&<button type="button" disabled={saving||requesting} className="mr-auto underline" onClick={()=>{setError(null);void load().catch((e:Error)=>setError(e.message));}}>{conflict?'تحميل المسودة المحفوظة وإلغاء تعديلاتي':'إعادة المحاولة'}</button>}
    </div>}
    {note&&<p role="status" className="inline-flex items-center gap-2 rounded-lg bg-success-soft p-3 text-sm text-success"><Check className="h-4 w-4"/>{note}</p>}
    {data&&<>
      {data.protectedTenant&&<p className="text-sm text-muted-foreground">الحساب الرئيسي محمي من تعديل مسودات الاشتراكات.</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {data.options.map(option=><label key={option.code}
          className={'flex items-center justify-between gap-3 rounded-xl border border-border p-3 text-sm ' +
            (!option.selectable?'opacity-60':'')}>
          <span className="flex items-center gap-2">
            <input type="checkbox"
              checked={apps.includes(option.code)}
              disabled={!option.selectable||option.group==='required'||saving||requesting||conflict||data.protectedTenant}
              onChange={e=>{
                setNote(null);
                setApps(old=>e.target.checked?[...old,option.code]:old.filter(x=>x!==option.code));
              }}/>
            <span>{appManagerLabel(option.code)}</span>
          </span>
          <span className="text-xs text-muted-foreground">
            {!option.selectable?'غير متاح حاليًا':groupNames[option.group]}
          </span>
        </label>)}
      </div>
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2 text-sm">الفروع المخطط لها
          <select aria-label="عدد الفروع للمسودة" value={branches}
            disabled={saving||requesting||conflict||data.protectedTenant}
            className="min-h-10 rounded-lg border border-border bg-background px-3"
            onChange={e=>{setBranches(Number(e.target.value));setNote(null);}}>
            {Array.from({length:20},(_,i)=>i+1).map(n=><option value={n} key={n}>{n}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">الدورية المحتملة
          <select aria-label="دورية المسودة" value={cycle}
            disabled={saving||requesting||conflict||data.protectedTenant}
            className="min-h-10 rounded-lg border border-border bg-background px-3"
            onChange={e=>{setCycle(e.target.value as Cycle);setNote(null);}}>
            <option value="monthly">شهري</option><option value="annual">سنوي</option>
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {data.draft? hasUnsavedEdits?'تعديلات غير محفوظة':'المسودة محفوظة · إصدار '+data.draft.revision : 'لسه مفيش مسودة محفوظة'}
        </p>
        {!data.protectedTenant&&<button type="button" disabled={saving||requesting||conflict||!!data.draft&&!hasUnsavedEdits} onClick={()=>void save()}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-5 py-2 font-semibold text-primary-foreground disabled:opacity-50">
          {saving?<Loader2 className="h-4 w-4 animate-spin"/>:<Check className="h-4 w-4"/>}
          حفظ المسودة
        </button>}
      </div>
      <div className="space-y-2 rounded-xl border border-border p-3">
        <h3 className="font-semibold">طلب مراجعة التكلفة</h3>
        <p className="text-xs leading-6 text-muted-foreground">
          بعد حفظ المسودة تقدر تطلب من الفريق مراجعة التكلفة. مفيش أسعار معتمدة أو دفع أو تأكيد شراء حاليًا.
        </p>
        <button type="button" onClick={()=>void requestPricing()}
          disabled={!data.draft||data.protectedTenant||saving||requesting||hasUnsavedEdits||conflict||!inquiriesLoaded||existingInquiry}
          className="min-h-10 rounded-lg border border-border px-4 py-2 text-sm font-semibold disabled:opacity-50">
          {requesting?'جاري تسجيل الطلب…':hasUnsavedEdits?'احفظ التعديلات الأول':existingInquiry?'تم تسجيل طلب لهذه المسودة':'طلب مراجعة السعر'}
        </button>
        {inquiryError&&<div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-destructive-soft p-3 text-xs text-destructive"><span>{inquiryError}</span><button type="button" className="underline" disabled={saving||requesting} onClick={()=>void loadInquiries()}>تحديث سجل الطلبات</button></div>}
        {inquiries.length>0&&<div className="space-y-1 text-xs text-muted-foreground">
          {inquiries.slice(0,5).map(r=><p key={r.requestId}>
            طلب مسودة رقم {r.draftRevision} · {r.status==='awaiting_pricing'?'في انتظار تحديد الأسعار':'مغلق'}
          </p>)}
        </div>}
      </div>
      <p className="text-xs leading-6 text-muted-foreground">
        عدد الفروع هنا للتخطيط فقط ولا يضيف فروع فعلية. لا توجد أي رسوم أو أسعار ملزمة،
        ومش هيتغير أي جزء من تشغيل المحل نتيجة الحفظ.
      </p>
    </>}
  </section>;
}
