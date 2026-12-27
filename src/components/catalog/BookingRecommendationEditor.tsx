'use client';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type State = { available: true; rank: number|null; eligible: boolean }|{ available:false };
function parseRank(value:string):number|null|undefined{
  if(value==='')return null;
  if(!/^[1-9][0-9]*$/.test(value))return undefined;
  const n=Number(value);
  return Number.isSafeInteger(n)&&n<=2147483647?n:undefined;
}
export default function BookingRecommendationEditor({serviceId}:{serviceId:number}){
  const id=useId();
  const [state,setState]=useState<State|null>(null);
  const [value,setValue]=useState('');
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  const [saved,setSaved]=useState(false);
  const [stale,setStale]=useState(false);
  const [reload,setReload]=useState(0);
  const writeAbort=useRef<AbortController|null>(null);
  const endpoint='/api/services/'+serviceId+'/booking-recommendation';
  useEffect(()=>{
    const controller=new AbortController();
    setState(null);setValue('');setPending(false);setError('');setSaved(false);setStale(false);
    fetch(endpoint,{signal:controller.signal,cache:'no-store'}).then(async response=>{
      const data=await response.json();
      if(controller.signal.aborted)return;
      if(!response.ok)throw new Error(data.error||'تعذر تحميل التوصية');
      if(data.available===false){setState({available:false});return;}
      if(data.available!==true||(data.rank!==null&&(typeof data.rank!=='number'||parseRank(String(data.rank))!==data.rank))||typeof data.eligible!=='boolean')
        throw new Error('إعداد التوصية غير صالح');
      setState({available:true,rank:data.rank,eligible:data.eligible});
      setValue(data.rank===null?'':String(data.rank));
    }).catch(err=>{if(!controller.signal.aborted)setError(err instanceof Error?err.message:'تعذر تحميل التوصية');});
    return ()=>{controller.abort();writeAbort.current?.abort();writeAbort.current=null;};
  },[endpoint,reload]);
  const next=parseRank(value);
  const canSave=state?.available===true&&next!==undefined&&next!==state.rank&&(next===null||state.eligible)&&!pending&&!stale;
  const save=useCallback(async()=>{
    if(!canSave||state?.available!==true||next===undefined||writeAbort.current)return;
    const controller=new AbortController();
    writeAbort.current=controller;
    setPending(true);setError('');setSaved(false);
    try{
      const response=await fetch(endpoint,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({rank:next,expectedRank:state.rank}),signal:controller.signal});
      const data=await response.json();
      if(controller.signal.aborted)return;
      if(!response.ok){if(response.status===409)setStale(true);throw new Error(data.error||'تعذر حفظ التوصية');}
      if(data.ok!==true||data.rank!==next)throw new Error('تعذر تأكيد حفظ التوصية');
      setState({...state,rank:next});setValue(next===null?'':String(next));setSaved(true);
    }catch(err){if(!controller.signal.aborted)setError(err instanceof Error?err.message:'تعذر حفظ التوصية');}
    finally{if(writeAbort.current===controller)writeAbort.current=null;if(!controller.signal.aborted)setPending(false);}
  },[canSave,endpoint,next,state]);
  return <section className="rounded-xl border border-border p-3 space-y-2">
    <div className="font-medium text-sm">الخدمات المميزة في الحجز الإلكتروني</div>
    <div className="text-xs text-muted-foreground">ترتيب 1 هو الأول. اتركه فارغًا لإلغاء التوصية. لا يغير السعر أو مدة الخدمة أو ترتيب الفئة.</div>
    {state===null&&!error?<p role="status" className="text-xs text-muted-foreground">جارٍ تحميل التوصية...</p>:null}
    {state?.available===false?<p className="text-xs text-muted-foreground">إعداد التوصية غير متاح بعد</p>:null}
    {state?.available===true?<div className="space-y-2">
      {!state.eligible?<p className="text-xs text-muted-foreground">الخدمة غير متاحة للحجز؛ يمكنك فقط إلغاء توصية محفوظة.</p>:null}
      <Label htmlFor={id}>ترتيب التوصية</Label>
      <Input id={id} type="number" inputMode="numeric" min={1} max={2147483647} step={1} value={value} disabled={pending||stale}
        onChange={e=>{setValue(e.target.value);setError('');setSaved(false);}} placeholder="بدون توصية" />
      <Button type="button" size="sm" onClick={()=>void save()} disabled={!canSave}>{pending?'جارٍ الحفظ...':'حفظ التوصية'}</Button>
    </div>:null}
    {error?<p role="alert" className="text-xs text-destructive">{error}</p>:null}
    {(stale||(state===null&&error))?<Button type="button" size="sm" variant="outline" onClick={()=>setReload(n=>n+1)}>إعادة تحميل التوصية</Button>:null}
    {saved?<p role="status" className="text-xs text-foreground">تم حفظ التوصية</p>:null}
  </section>;
}
