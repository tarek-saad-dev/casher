'use client';

import {useEffect,useRef,useState} from 'react';

const endpoint='/api/admin/hr/employee-ledger/correction-47302';
const money=(cents:number)=>(cents/100).toLocaleString('en-EG',{minimumFractionDigits:2,maximumFractionDigits:2})+' ج.م';
type Preview={status:'preview';branchId:number;employeeId:number;deductionLedgerId:number;advanceLedgerId:number;
  originalDebitsCents:number[];correctedDebitCents:number;beforeBalanceCents:number;afterBalanceCents:number;
  treasuryOutgoingCents:number;treasuryIncomingCents:number;expectedFingerprint:string;applyEnabled:boolean};
type Corrected={status:'corrected';afterBalanceCents:number;eventId?:number};
type Result=Preview|Corrected;
async function response(res:Response):Promise<Result>{
  const data=await res.json();
  if(!res.ok||!['preview','corrected'].includes(data.status))throw Error(data.error||'تعذر التحقق من التصحيح');
  return data as Result;
}

export default function HistoricalCorrectionPage(){
  const [result,setResult]=useState<Result|null>(null);
  const [error,setError]=useState('');
  const [reason,setReason]=useState('');
  const [review,setReview]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(true);
  const [locked,setLocked]=useState(false);
  const inFlight=useRef(false);
  const requestKey=useRef<string|null>(null);
  async function load(){
    setBusy(true);setError('');setLocked(false);setConfirmed(false);setResult(null);
    try{setResult(await response(await fetch(endpoint+'?expectedBranchId=1',{cache:'no-store'})));}
    catch(e){setError(e instanceof Error?e.message:'تعذر تحميل المعاينة');}
    finally{setBusy(false);}
  }
  useEffect(()=>{void load();},[]);
  const eligible=result?.status==='preview'&&result.branchId===1&&result.applyEnabled===true
    &&/^[0-9a-f]{64}$/.test(review)&&reason.trim().length>0&&reason.trim().length<=300&&confirmed&&!busy&&!locked;
  async function apply(){
    if(!eligible||result?.status!=='preview'||inFlight.current)return;
    inFlight.current=true;setBusy(true);setLocked(true);setError('');
    try{
      requestKey.current??=crypto.randomUUID();
      const data=await response(await fetch(endpoint,{
        method:'POST',headers:{'content-type':'application/json','idempotency-key':requestKey.current},
        body:JSON.stringify({expectedBranchId:result.branchId,employeeId:result.employeeId,
          deductionLedgerId:result.deductionLedgerId,advanceLedgerId:result.advanceLedgerId,
          expectedFingerprint:result.expectedFingerprint,partnerReviewFingerprint:review,
          reason:reason.trim(),confirmation:'APPLY_47302_DEBIT_35_TO_15'})
      }));
      if(data.status!=='corrected')throw Error('لم يتم إثبات تطبيق التصحيح؛ أعد تحميل المعاينة');
      setResult(data);
    }catch(e){setError((e instanceof Error?e.message:'تعذر تأكيد التطبيق')+' — أعد تحميل المعاينة قبل إعادة المحاولة.');}
    finally{setBusy(false);inFlight.current=false;}
  }
  return <main dir="rtl" className="mx-auto max-w-lg space-y-4 p-6">
    <h1 className="text-xl font-bold">تصحيح تاريخي محدد — جليم</h1>
    <p>تصحيح قيد قديم فقط. لا توجد حركة خزنة جديدة.</p>
    {error&&<p role="alert">{error}</p>}
    {result?.status==='corrected'&&<section><h2>تم التصحيح وتسجيل التدقيق</h2><p>الرصيد بعد التصحيح: {money(result.afterBalanceCents)}</p>{result.eventId&&<p>مرجع التدقيق: {result.eventId}</p>}</section>}
    {result?.status==='preview'&&<section className="space-y-3">
      <dl className="grid gap-2">
        <dt>الخصومات القديمة المرتبطة</dt><dd>{money(result.originalDebitsCents.reduce((sum,n)=>sum+n,0))}</dd>
        <dt>الخصم الصحيح</dt><dd>{money(result.correctedDebitCents)}</dd>
        <dt>الرصيد الحالي</dt><dd>{money(result.beforeBalanceCents)}</dd>
        <dt>الرصيد بعد التصحيح</dt><dd>{money(result.afterBalanceCents)}</dd>
        <dt>الخزنة (صادر / وارد دون تغيير)</dt><dd>{money(result.treasuryOutgoingCents)} / {money(result.treasuryIncomingCents)}</dd>
      </dl>
      {!result.applyEnabled?<p>التطبيق غير مفعل</p>:<div className="grid gap-3">
        <label>بصمة مراجعة الشركاء<input className="block w-full border p-2" dir="ltr" maxLength={64} value={review} onChange={e=>setReview(e.target.value)}/></label>
        <label>سبب التصحيح<input className="block w-full border p-2" maxLength={300} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> أقر بمراجعة التصحيح</label>
        <button type="button" disabled={!eligible} onClick={()=>void apply()} className="border p-2 disabled:opacity-50">تطبيق التصحيح</button>
      </div>}
    </section>}
    <button type="button" disabled={busy} onClick={()=>void load()} className="border p-2">تحديث المعاينة</button>
  </main>;
}
