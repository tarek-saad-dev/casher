'use client';
import {useEffect,useRef,useState} from 'react';
import type {Customer,CartItem} from '@/lib/types';
import {decemberBlockReason,decemberErrorMessage,decemberRuleLabels,type DecemberPreview,type DecemberRule,type DecemberGroupContext,type DecemberGroupTarget} from '@/lib/campaigns/december-exam/posUx';
import DecemberGroupLookup from './DecemberGroupLookup';
type Participant={ParticipantId:string;DisplayName:string;PhoneMasked:string;ReferralCode:string;ClientId:number|null;IsStudent:boolean;Institution:string|null;FacultyOrSpecialization:string|null;IdentityVerifiedAtUtc:string|null;StudentVerifiedAtUtc:string|null};
export type DecemberOffer={percent:number;discountMinor:number;payableMinor:number;rules:DecemberRule[]};
export type DecemberCheckoutControls={active:boolean;busy:boolean;canApply:boolean;stale?:boolean;error?:string;offer?:DecemberOffer;onApply:()=>void;onClear:()=>void;onConfirm?:()=>void};
const endpoint='/api/admin/offers/december/participants';
const primary='w-full min-h-11 rounded-lg bg-destructive px-3 py-2 font-bold text-destructive-foreground disabled:opacity-50';
const secondary='min-h-10 rounded-lg border px-3 py-2 font-medium disabled:opacity-50';
const money=(n:number)=>(n/100).toFixed(2)+' ج.م';

function CustomerFlow({customer,items,checkout,onGroup,saving,registrationCode}:{customer:Customer;items:CartItem[];checkout?:DecemberCheckoutControls;onGroup:(code:string)=>void;saving:boolean;registrationCode?:string}){
 const clientId=customer.ClientID;
 const [search,setSearch]=useState(registrationCode??customer.Mobile??''),[item,setItem]=useState<Participant|null>(null);
 const [identity,setIdentity]=useState(false),[card,setCard]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [preview,setPreview]=useState<DecemberPreview|null>(null),[loading,setLoading]=useState(true),[version,setVersion]=useState(0);
 const lookupVersion=useRef(0);
 const refresh=()=>{setPreview(null);setLoading(true);setVersion(v=>v+1);};
 useEffect(()=>{
  const controller=new AbortController();
  setLoading(true);setPreview(null);
  void (async()=>{try{
   const r=await fetch('/api/pos/offers/december/preview?clientId='+clientId,{cache:'no-store',signal:controller.signal});
   const d=await r.json();if(controller.signal.aborted)return;
   if(!r.ok||d.ok!==true)throw Error(d.code);
   setPreview(d);
  }catch{if(!controller.signal.aborted)setPreview(null);}
  finally{if(!controller.signal.aborted)setLoading(false);}})();
  return()=>controller.abort();
 },[clientId,version]);
 useEffect(()=>{
  if(!registrationCode){setBusy(false);return;}
  const controller=new AbortController();const attempt=++lookupVersion.current;
  setSearch(registrationCode);setItem(null);setIdentity(false);setCard(false);setMessage('');setBusy(true);
  void (async()=>{try{
   const r=await fetch(endpoint+'?code='+encodeURIComponent(registrationCode),{cache:'no-store',signal:controller.signal});
   const d=await r.json();if(controller.signal.aborted||attempt!==lookupVersion.current)return;
   if(!r.ok||d.ok!==true)throw Error(d.code);
   if(d.items.length!==1){setMessage('لا يوجد تسجيل مطابق.');return;}
   setItem(d.items[0]);
  }catch(e){if(!controller.signal.aborted&&attempt===lookupVersion.current)setMessage(decemberErrorMessage(e instanceof Error?e.message:null));}
  finally{if(!controller.signal.aborted&&attempt===lookupVersion.current)setBusy(false);}})();
  return()=>controller.abort();
 },[registrationCode]);
 const mismatch=!!item&&((item.ClientId!==null&&item.ClientId!==clientId)||(!!preview?.registered&&item.ClientId!==clientId));
 const block=busy?'انتظر انتهاء اعتماد التسجيل.':loading?'جاري فحص الاستحقاق…':mismatch?'الكود مرتبط بعميل آخر.':decemberBlockReason(preview,items,checkout?.canApply??false);
 async function find(value:string){
  if(busy||saving||checkout?.busy||checkout?.active||!value.trim())return;
  const attempt=++lookupVersion.current;
  setBusy(true);setItem(null);setIdentity(false);setCard(false);setMessage('');
  try{
   const key=/^CUT-/i.test(value.trim())?'code':'phone';
   const r=await fetch(endpoint+'?'+key+'='+encodeURIComponent(value.trim()),{cache:'no-store'});
   const d=await r.json();if(attempt!==lookupVersion.current)return;
   if(!r.ok||d.ok!==true)throw Error(d.code);
   if(d.items.length!==1){setMessage('لا يوجد تسجيل مطابق. راجع الكود أو اطلب من العميل التسجيل.');return;}
   setItem(d.items[0]);
  }catch(e){if(attempt===lookupVersion.current)setMessage(decemberErrorMessage(e instanceof Error?e.message:null));}
  finally{if(attempt===lookupVersion.current)setBusy(false);}
 }
 async function approve(){
  if(!item||!identity||busy||saving||checkout?.busy||checkout?.active||mismatch)return;
  const selected=item;setBusy(true);setMessage('');
  try{
   const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({participantId:selected.ParticipantId,clientId,confirmedInPerson:true,studentCardChecked:card})});
   const d=await r.json();if(!r.ok||d.ok!==true)throw Error(d.code);
   setItem({...selected,ClientId:clientId,IdentityVerifiedAtUtc:selected.IdentityVerifiedAtUtc??new Date().toISOString(),StudentVerifiedAtUtc:card?new Date().toISOString():selected.StudentVerifiedAtUtc});
   setIdentity(false);setCard(false);setMessage('تم اعتماد التسجيل.');refresh();
  }catch(e){setMessage(decemberErrorMessage(e instanceof Error?e.message:null));}
  finally{setBusy(false);}
 }
 const ready=!!preview?.active&&preview.registered&&!preview.alreadyRedeemed&&!preview.identityReview&&!mismatch;
 const locked=saving||!!checkout?.active||!!checkout?.busy||!!checkout?.offer;
 const needsApproval=!!item&&!mismatch&&(!item.IdentityVerifiedAtUtc||item.ClientId===null||(item.IsStudent&&!item.StudentVerifiedAtUtc));
 return <div className="space-y-3">
  <div className="flex items-center justify-between gap-2">
   <span className="font-semibold">{customer.Name}</span>
   <button type="button" className="underline text-xs" disabled={loading||busy||locked} onClick={refresh}>تحديث الحالة</button>
  </div>
  <div role="status" className="rounded-lg border p-2 text-sm font-medium">
   {loading?'جاري التحقق…':!preview?'تعذر فحص الحالة — اضغط تحديث الحالة':!preview.active?'الحملة غير مفعلة':preview.alreadyRedeemed?'العرض مستخدم من قبل':preview.identityReview?'الهوية تحتاج مراجعة':ready?'✓ التسجيل معتمد — جهّز الخدمات':'١. ابحث عن التسجيل واعتمده'}
  </div>
  {preview?.active&&!preview.alreadyRedeemed&&!checkout?.active&&<div className="space-y-2">
   <form onSubmit={e=>{e.preventDefault();void find(search);}} className="flex gap-2">
    <input value={search} onChange={e=>{setSearch(e.target.value);setItem(null);setIdentity(false);setCard(false);setMessage('');}} disabled={busy||locked} required placeholder="كود ديسمبر أو الموبايل" aria-label="بحث تسجيل ديسمبر" dir="ltr" className="border rounded-lg px-2 min-w-0 flex-1 bg-background"/>
    <button disabled={busy||locked} className={secondary}>{busy?'جاري…':'بحث'}</button>
   </form>
   {!ready&&!item&&<p className="text-xs text-muted-foreground">رقم العميل جاهز للبحث، أو الصق الكود من موبايله.</p>}
   {item&&<div className="space-y-2 rounded-lg border p-3">
    <p className="font-bold">{item.DisplayName} · {item.PhoneMasked}</p>
    {item.IsStudent&&<p className="text-xs">{item.Institution} {item.FacultyOrSpecialization}</p>}
    {mismatch?<p role="alert" className="text-destructive">الكود لا يطابق العميل المختار. غيّر العميل أو ابحث عن تسجيله الصحيح.</p>:needsApproval?<div className="space-y-2">
     <label className="flex gap-2 items-center min-h-10"><input type="checkbox" checked={identity} disabled={locked||busy} onChange={e=>setIdentity(e.target.checked)}/> تحققت من الهوية والرقم حضوريًا</label>
     {item.IsStudent&&!item.StudentVerifiedAtUtc&&<label className="flex gap-2 items-center min-h-10"><input type="checkbox" checked={card} disabled={locked||busy} onChange={e=>setCard(e.target.checked)}/> تحققت من كارنيه الطالب</label>}
     <button type="button" disabled={!identity||busy||locked} onClick={()=>void approve()} className={primary}>اعتماد التسجيل{item.IsStudent&&!item.StudentVerifiedAtUtc&&!card?' بدون خصم الطالب':''}</button>
    </div>:<p className="text-sm text-success">✓ التسجيل معتمد</p>}
    {!mismatch&&<button type="button" className="underline text-xs" onClick={()=>onGroup(item.ReferralCode)}>متابعة شلة هذا العميل</button>}
   </div>}
  </div>}
  {message&&<p role="status" className="text-sm">{message}</p>}
  {ready&&preview&&<div className="rounded-lg border p-3 space-y-1 text-xs">
   <p className="font-semibold text-sm">٢. شروط الخصم</p>
   <p>أول زيارة: {preview.firstVisit?'✓ مؤهل':'غير مؤهل'} · الطالب: {preview.studentVerified?'✓ معتمد':'غير معتمد'}</p>
   <p>CUT CLUB: {preview.clubLinked?'✓ مؤهل':'غير مؤهل'}</p>
   <p>الصحاب: {preview.confirmed} مؤكدة · {preview.pending} معلقة</p>
   <p className="font-bold">الخصم المبدئي {preview.partialPercent}% قبل فحص الخدمات</p>
  </div>}
  {checkout&&<div className="space-y-2">
   {checkout.error&&<p role="alert" className="rounded border border-destructive p-2 text-destructive text-xs">{checkout.error}</p>}
   {checkout.stale&&<p role="alert" className="rounded border border-destructive p-2 text-destructive text-xs">اتغيرت الفاتورة. ألغِ الخصم وأعد حسابه قبل الحفظ.</p>}
   {checkout.offer&&!checkout.stale&&<div className="rounded-lg border p-3 space-y-1">
    <p className="font-bold">{checkout.active?'✓ الخصم مطبق على الفاتورة':'٣. راجع الخصم قبل التطبيق'}</p>
    {checkout.offer.rules.map(rule=><div className="flex justify-between text-xs" key={rule.code}><span>{decemberRuleLabels[rule.code]??rule.code}</span><span>{rule.percent}%</span></div>)}
    <div className="flex justify-between font-bold"><span>الخصم {checkout.offer.percent}%</span><span>{money(checkout.offer.discountMinor)}</span></div>
    <div className="flex justify-between font-bold"><span>المطلوب تحصيله</span><span>{money(checkout.offer.payableMinor)}</span></div>
    {checkout.offer.payableMinor===0&&<p className="text-xs">فاتورة بدون تحصيل. لا تستلم أي مبلغ.</p>}
   </div>}
   {checkout.active?<button type="button" className={secondary} disabled={saving} onClick={checkout.onClear}>إلغاء خصم ديسمبر</button>:checkout.offer?<div className="space-y-2">
    <button type="button" className={primary} disabled={!!block||checkout.busy||saving} onClick={checkout.onConfirm}>تطبيق الخصم على الفاتورة</button>
    <button type="button" className="underline text-xs" disabled={saving} onClick={checkout.onClear}>إلغاء المعاينة / إعادة الحساب</button>
   </div>:<button type="button" className={primary} disabled={!!block||checkout.busy||saving} onClick={checkout.onApply}>{checkout.busy?'جاري حساب الخصم…':'احسب خصم ديسمبر'}</button>}
   {!checkout.active&&block&&<p role="status" className="text-xs text-muted-foreground">{block}</p>}
   <p className="text-xs text-muted-foreground">الخصم يُستهلك بعد حفظ الفاتورة فقط. السيرفر يعيد التحقق قبل الحفظ.</p>
  </div>}
 </div>;
}
export type DecemberGroupControls={selection:DecemberGroupContext|null;onSelection:(v:DecemberGroupContext|null)=>void;switchBlock:string|null;onTarget:(target:DecemberGroupTarget)=>void;onSkipMember:()=>void;registrationCode?:string};
export default function DecemberReception({customer,items,checkout,saving,saleVersion=0,groupControls}:{customer:Customer|null;items:CartItem[];checkout?:DecemberCheckoutControls;saving:boolean;saleVersion?:number;groupControls?:DecemberGroupControls}){
 const [opened,setOpened]=useState(false);
 const group=groupControls?.selection??null;
 const expanded=opened||!!group||!!groupControls?.registrationCode||!!checkout?.active||!!checkout?.offer;
 return <section dir="rtl" className="rounded-xl border border-destructive/50 p-3 text-sm space-y-3">
  <button type="button" onClick={()=>setOpened(v=>!v)} disabled={!!group||!!groupControls?.registrationCode||!!checkout?.active||!!checkout?.offer} className="flex min-h-10 w-full items-center justify-between font-bold" aria-expanded={expanded}>
   <span>عرض الصحاب — ديسمبر</span><span className="text-xs text-muted-foreground">{checkout?.active||checkout?.offer?'خصم قيد المراجعة / التطبيق':group?'متابعة الشلة':opened?'طيّ التفاصيل':'فتح العرض'}</span>
  </button>
  {expanded&&<>
   {customer?<CustomerFlow key={customer.ClientID+'-'+(customer.Mobile??'')+'-'+saleVersion} customer={customer} items={items} checkout={checkout} saving={saving} registrationCode={groupControls?.registrationCode} onGroup={code=>groupControls?.onSelection({code,version:(group?.version??0)+1})}/>:<><p>اختار العميل أولًا من شاشة البيع.</p>{checkout?.active&&<button type="button" className={secondary} disabled={saving} onClick={checkout.onClear}>إلغاء خصم الفاتورة السابقة</button>}</>}
   {groupControls?.registrationCode&&!checkout?.active&&<div className="rounded-lg border p-2 text-xs space-y-2"><p>لو العميل مش هيستخدم عرض ديسمبر، اختار المتابعة بدون العرض صراحةً. الدعوة لا تتأكد بدون هوية معتمدة وأول فاتورة مؤهلة ومدفوعة.</p><button type="button" className="underline" disabled={saving||checkout?.busy} onClick={groupControls.onSkipMember}>متابعة بدون العرض</button></div>}
   {groupControls&&<DecemberGroupLookup selection={group} onSelection={groupControls.onSelection} saleVersion={saleVersion} selectedClientId={customer?.ClientID} switchBlock={groupControls.switchBlock} onTarget={groupControls.onTarget}/>}
  </>}
 </section>;
}
