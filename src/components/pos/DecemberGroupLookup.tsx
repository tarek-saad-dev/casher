'use client';
import {useEffect,useState} from 'react';
import {decemberErrorMessage} from '@/lib/campaigns/december-exam/posUx';
type Person={ParticipantId:string;DisplayName:string;ClientId:number|null;IdentityVerifiedAtUtc:string|null;Status?:string;HasSale?:number;Used?:number};
export default function DecemberGroupLookup({selection,saleVersion=0}:{selection?:{code:string;version:number}|null;saleVersion?:number}){
 const [code,setCode]=useState(''),[query,setQuery]=useState<{code:string;version:number}|null>(null),[owner,setOwner]=useState<Person|null>(null),[friends,setFriends]=useState<Person[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{if(selection){setCode(selection.code);setQuery(selection);}},[selection]);
 useEffect(()=>{
  if(!query)return;
  const controller=new AbortController();setBusy(true);setError('');setOwner(null);setFriends([]);
  void (async()=>{try{
   const r=await fetch('/api/pos/offers/december/group?code='+encodeURIComponent(query.code),{cache:'no-store',signal:controller.signal});
   const d=await r.json();if(controller.signal.aborted)return;
   if(!r.ok||d.ok!==true)throw Error(d.code);
   setOwner(d.owner);setFriends(d.friends);
  }catch(e){if(!controller.signal.aborted)setError(decemberErrorMessage(e instanceof Error?e.message:null));}
  finally{if(!controller.signal.aborted)setBusy(false);}})();
  return()=>controller.abort();
 },[query,saleVersion]);
 const confirmed=friends.filter(f=>f.Status==='CONFIRMED').length;
 const pending=friends.filter(f=>f.Status==='PENDING').length;
 return <section dir="rtl" className="border-t pt-3 space-y-2">
  <h2 className="font-bold">متابعة الشلة</h2>
  <p className="text-xs text-muted-foreground">اعتمد واحفظ فاتورة كل صاحب أولًا، ثم احسب خصم صاحب الدعوة.</p>
  <form onSubmit={e=>{e.preventDefault();setQuery(old=>({code:code.trim(),version:(old?.version??0)+1}));}} className="flex gap-2">
   <input required aria-label="كود صاحب الدعوة" value={code} onChange={e=>{setCode(e.target.value);setQuery(null);setOwner(null);setFriends([]);setBusy(false);setError('');}} placeholder="كود صاحب الشلة" dir="ltr" maxLength={20} className="min-w-0 flex-1 border rounded-lg bg-background p-2"/>
   <button disabled={busy||!code.trim()} className="min-h-10 border rounded-lg px-2">{busy?'جاري…':'عرض / تحديث'}</button>
  </form>
  {error&&<p role="alert">{error}</p>}
  {owner&&<>
   <p className="font-bold">صاحب الدعوة: {owner.DisplayName} {owner.Used?' — استهلك العرض':''}</p>
   <div className="grid grid-cols-3 gap-1 text-center text-xs">{[[confirmed,'مؤكدة'],[pending,'معلقة'],[friends.length-confirmed-pending,'غير مؤهلة / مراجعة']].map(([n,label])=><div key={label} className="rounded border p-2"><strong className="block text-base">{n}</strong>{label}</div>)}</div>
   <div className="space-y-1">{friends.map(f=><div className="border rounded p-2" key={f.ParticipantId}><p className="font-medium">{f.DisplayName}</p><p className="text-xs">{f.Status==='CONFIRMED'?'✓ أول زيارة مدفوعة مؤكدة':f.Status==='REVIEW'?'الفاتورة تحتاج مراجعة الإدارة':f.Status!=='PENDING'?'غير مؤهل / ملغى':!f.IdentityVerifiedAtUtc?'١. اعتماد الهوية مطلوب':f.HasSale?'زيارة موجودة — راجع الإدارة':'٢. في انتظار أول فاتورة مؤهلة ومدفوعة'}</p></div>)}</div>
   {!friends.length&&<p>لا توجد دعوات مسجلة.</p>}{friends.length===100&&<p className="text-xs">النتائج المعروضة أول 100 دعوة.</p>}
   <p className="text-xs text-muted-foreground">تتحدث القائمة بعد الحفظ في هذه الشاشة. كل فاتورة مستقلة؛ التسجيل وحده لا يؤكد الدعوة.</p>
  </>}
 </section>;
}
