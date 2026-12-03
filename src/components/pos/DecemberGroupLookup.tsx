'use client';
import {useEffect,useRef,useState} from 'react';
import {decemberErrorMessage,decemberFriendTier,type DecemberGroupContext,type DecemberGroupTarget} from '@/lib/campaigns/december-exam/posUx';
type Person={ParticipantId:string;DisplayName:string;ClientId:number|null;IdentityVerifiedAtUtc:string|null;Status?:string;HasSale?:number;Used?:number;Active?:number;Friend1Pct?:number;Friend2Pct?:number;Friend3Pct?:number};
type Counts={Confirmed:number;Pending:number;Total:number};
export default function DecemberGroupLookup({selection,onSelection,saleVersion=0,selectedClientId,switchBlock,onTarget}:{selection:DecemberGroupContext|null;onSelection:(v:DecemberGroupContext|null)=>void;saleVersion?:number;selectedClientId?:number;switchBlock:string|null;onTarget:(target:DecemberGroupTarget)=>void}){
 const [code,setCode]=useState(selection?.code??''),[owner,setOwner]=useState<Person|null>(null),[friends,setFriends]=useState<Person[]>([]),[counts,setCounts]=useState<Counts|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[targetBusy,setTargetBusy]=useState<string|null>(null);
 const targetController=useRef<AbortController|null>(null);
 const onTargetRef=useRef(onTarget);onTargetRef.current=onTarget;
 useEffect(()=>{setCode(selection?.code??'');},[selection]);
 useEffect(()=>{
  if(!selection){setOwner(null);setFriends([]);setCounts(null);setBusy(false);setError('');return;}
  const controller=new AbortController();setBusy(true);setError('');setOwner(null);setFriends([]);setCounts(null);
  void (async()=>{try{
   const r=await fetch('/api/pos/offers/december/group?code='+encodeURIComponent(selection.code),{cache:'no-store',signal:controller.signal});
   const d=await r.json();if(controller.signal.aborted)return;
   if(!r.ok||d.ok!==true)throw Error(d.code);
   setOwner(d.owner);setFriends(d.friends);setCounts(d.counts);
  }catch(e){if(!controller.signal.aborted)setError(decemberErrorMessage(e instanceof Error?e.message:null));}
  finally{if(!controller.signal.aborted)setBusy(false);}})();
  return()=>controller.abort();
 },[selection,saleVersion]);
 useEffect(()=>()=>targetController.current?.abort(),[]);
 async function openMember(person:Person){
  if(!selection||switchBlock||targetController.current||busy||!owner?.Active||owner.Used)return;
  const controller=new AbortController();targetController.current=controller;setTargetBusy(person.ParticipantId);setError('');
  try{
   const r=await fetch('/api/pos/offers/december/group?'+new URLSearchParams({code:selection.code,member:person.ParticipantId}),{cache:'no-store',signal:controller.signal});
   const d=await r.json();if(controller.signal.aborted)return;
   if(!r.ok||d.ok!==true)throw Error(d.code);
   onTargetRef.current(d);
  }catch(e){if(!controller.signal.aborted)setError(decemberErrorMessage(e instanceof Error?e.message:null));}
  finally{if(targetController.current===controller){targetController.current=null;if(!controller.signal.aborted)setTargetBusy(null);}}
 }
 const confirmed=counts?.Confirmed??0,pending=counts?.Pending??0;
 const rates:[number,number,number]=[owner?.Friend1Pct??0,owner?.Friend2Pct??0,owner?.Friend3Pct??0];
 const disabled=!!switchBlock||busy||!!targetBusy||!owner?.Active||!!owner.Used;
 const openButton=(person:Person,label:string)=><button type="button" disabled={disabled} className="w-full min-h-10 rounded-lg border px-2 text-xs font-semibold disabled:opacity-50" onClick={()=>void openMember(person)}>{targetBusy===person.ParticipantId?'جاري فتح العميل…':person.ClientId!==null&&person.ClientId===selectedClientId?'متابعة العميل الحالي':label}</button>;
 return <section dir="rtl" className="border-t pt-3 space-y-2">
  <div className="flex items-center justify-between"><h2 className="font-bold">متابعة الشلة</h2>{selection&&<button type="button" disabled={!!targetBusy} className="underline text-xs" onClick={()=>onSelection(null)}>إنهاء المتابعة</button>}</div>
  <p className="text-xs text-muted-foreground">اعتمد واحفظ فاتورة كل صاحب أولًا، ثم ارجع لصاحب الدعوة.</p>
  <form onSubmit={e=>{e.preventDefault();if(code.trim()&&!targetBusy)onSelection({code:code.trim().toUpperCase(),version:(selection?.version??0)+1});}} className="flex gap-2">
   <input required aria-label="كود صاحب الدعوة" value={code} onChange={e=>{setCode(e.target.value);}} disabled={!!targetBusy} placeholder="كود صاحب الشلة" dir="ltr" maxLength={20} className="min-w-0 flex-1 border rounded-lg bg-background p-2"/>
   <button disabled={busy||!!targetBusy||!code.trim()} className="min-h-10 border rounded-lg px-2">{busy?'جاري…':'عرض / تحديث'}</button>
  </form>
  {error&&<p role="alert" className="text-destructive text-xs">{error}</p>}
  {owner&&counts&&<>
   <p className="font-bold">صاحب الدعوة: {owner.DisplayName} {owner.Used?' — استهلك العرض':''}</p>
   <div className="grid grid-cols-3 gap-1 text-center text-xs">{[[confirmed,'مؤكدة'],[pending,'معلقة'],[counts.Total-confirmed-pending,'غير مؤهلة / مراجعة']].map(([n,label])=><div key={label} className="rounded border p-2"><strong className="block text-base">{n}</strong>{label}</div>)}</div>
   <div className="rounded-lg border p-2 text-xs space-y-1"><p>خصم الصحاب المؤكد: <strong>{decemberFriendTier(confirmed,rates)}%</strong></p>{pending>0&&!owner.Used&&<p>لو كل المعلقة تأهلت: حتى {decemberFriendTier(confirmed+pending,rates)}% (مش خصم مضمون).</p>}</div>
   {switchBlock&&<p role="status" className="text-xs text-muted-foreground">{switchBlock}</p>}
   {!owner.Active&&<p className="text-xs">الحملة غير مفعلة.</p>}
   <div className="space-y-2">{friends.map(f=><div className="border rounded-lg p-2 space-y-1" key={f.ParticipantId}><p className="font-medium">{f.DisplayName}</p><p className="text-xs">{f.Status==='CONFIRMED'?'✓ أول زيارة مدفوعة مؤكدة':f.Status==='REVIEW'?'الفاتورة تحتاج مراجعة الإدارة':f.Status!=='PENDING'?'غير مؤهل / ملغى':!f.IdentityVerifiedAtUtc?'١. اعتماد الهوية مطلوب':f.HasSale?'زيارة موجودة — راجع الإدارة':'٢. في انتظار أول فاتورة مؤهلة ومدفوعة'}</p>{f.Status==='PENDING'&&!f.HasSale&&openButton(f,'فتح فاتورة الصاحب')}</div>)}</div>
   {!friends.length&&<p>لا توجد دعوات مسجلة.</p>}{counts.Total>friends.length&&<p className="text-xs">القائمة تعرض أول {friends.length}؛ الإجماليات تشمل الكل.</p>}
   {pending>0&&!owner.Used&&<p className="text-xs font-medium">فيه دعوات معلقة؛ إنهاء فاتورة صاحب الدعوة الآن يثبت الخصم الحالي فقط.</p>}
   {!owner.Used&&openButton(owner,'الرجوع لصاحب الدعوة')}
   <p className="text-xs text-muted-foreground">تتحدث القائمة بعد الحفظ. كل فاتورة مستقلة؛ التسجيل وحده لا يؤكد الدعوة.</p>
  </>}
 </section>;
}
