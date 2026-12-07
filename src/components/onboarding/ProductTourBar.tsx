'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ArrowLeft, ArrowRight, CircleHelp, LocateFixed, X } from 'lucide-react';
import { useTenantShell } from '@/components/tenant/TenantShellProvider';
import { usePermissions } from '@/components/providers/PermissionsProvider';
import { resolveProductTour, nextTourIndex, type ProductTour } from '@/platform/onboarding/productTour';

const highlightClasses=['outline','outline-2','outline-primary','outline-offset-2'];
export function ProductTourGuide({tour}:{tour:ProductTour}) {
  const [open,setOpen]=useState(false);
  const [step,setStep]=useState(0);
  const [message,setMessage]=useState('');
  const cleanup=useRef<(()=>void)|null>(null);
  const removeHighlight=()=>{cleanup.current?.();cleanup.current=null;};
  useEffect(()=>()=>cleanup.current?.(),[]);
  const current=tour.steps[step];
  function close(){removeHighlight();setOpen(false);setStep(0);setMessage('');}
  function move(direction:1|-1){removeHighlight();setMessage('');setStep(i=>nextTourIndex(i,tour.steps.length,direction));}
  function locate(){
    removeHighlight();
    const candidates=Array.from(document.querySelectorAll<HTMLElement>('[data-drvo-tour]'));
    const element=candidates.find(el=>el.dataset.drvoTour===current.target && el.getClientRects().length>0 && el.checkVisibility({visibilityProperty:true}));
    if(!element){setMessage('الإجراء مش ظاهر حاليًا. راجع حالة الصفحة والصلاحيات أو اقفل أي نافذة مفتوحة وحاول تاني.');return;}
    const added=highlightClasses.filter(c=>!element.classList.contains(c));
    element.classList.add(...added);
    element.scrollIntoView({block:'nearest',inline:'nearest',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    if(element.matches('button:not(:disabled),a[href],select:not(:disabled),input:not(:disabled)'))element.focus({preventScroll:true});
    const clear=()=>element.classList.remove(...added);
    const timeout=window.setTimeout(clear,5000);
    cleanup.current=()=>{window.clearTimeout(timeout);clear();};
    setMessage('تم تحديد مكان الإجراء. نفّذه بنفسك لو محتاج.');
  }
  return <div dir="rtl" className="shrink-0 border-b border-border bg-card px-3 py-2 text-foreground">
    {!open?<button type="button" onClick={()=>setOpen(true)} className="inline-flex min-h-9 items-center gap-2 rounded-lg px-2 text-xs font-bold text-primary hover:bg-muted"><CircleHelp className="h-4 w-4"/> شرح تفاعلي: {tour.title}</button>
    :<section aria-label="الشرح التفاعلي" className="mx-auto max-w-5xl">
      <div className="flex items-center justify-between gap-2"><div className="flex flex-wrap items-center gap-2"><span className="text-xs font-bold text-brand">{tour.title}</span><span className="text-xs text-muted-foreground">خطوة {step+1} من {tour.steps.length}</span></div><button type="button" onClick={close} aria-label="إغلاق الشرح" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg hover:bg-muted"><X className="h-4 w-4"/></button></div>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1"><h2 className="text-sm font-black">{current.title}</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">{current.instruction}</p></div>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" onClick={locate} className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-bold text-primary-foreground"><LocateFixed className="h-4 w-4"/> ورّيني مكانه</button>
          {step>0&&<button type="button" onClick={()=>move(-1)} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border px-2 text-xs font-bold"><ArrowRight className="h-3 w-3"/> السابق</button>}
          {step+1<tour.steps.length?<button type="button" onClick={()=>move(1)} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border px-2 text-xs font-bold">التالي <ArrowLeft className="h-3 w-3"/></button>:<button type="button" onClick={close} className="min-h-9 rounded-lg border border-border px-2 text-xs font-bold">إنهاء الشرح</button>}
        </div>
      </div>
      <p role="status" className="text-xs leading-5 text-muted-foreground">{message}</p>
    </section>}
  </div>;
}

export default function ProductTourBar(){
  const pathname=usePathname();
  const {snapshot,loading}=useTenantShell();
  const {access,loading:permissionLoading,canSeePage}=usePermissions();
  if(loading||permissionLoading||!snapshot||!access)return null;
  const tour=resolveProductTour({pathname,tenantCode:snapshot.tenant.code,industry:snapshot.tenant.industryPackCode,subscribed:snapshot.subscription.allowed,admin:access.userLevel==='admin'||access.roles.includes('admin')||access.isSuperAdmin,partnerOnly:access.isPartnerOnly,installed:snapshot.installedApps,allowed:canSeePage(pathname)});
  if(!tour)return null;
  return <ProductTourGuide key={snapshot.tenant.tenantId+':'+access.userID+':'+pathname} tour={tour}/>;
}
