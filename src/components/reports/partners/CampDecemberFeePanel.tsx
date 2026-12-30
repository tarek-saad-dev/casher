'use client';
import {useRef,useState} from 'react';
import {CAMP_FEE_CONFIRMATION} from '@/lib/branch/campDecemberFeePolicy';

type Result={status:'preview'|'applied';branchId:number;branchCode:string;effectiveFrom:string;before:number;after:number;
  gleemDecember:number;november:number;managementFeeId?:number};
const endpoint='/api/admin/partners/fee/camp-december';
async function read(res:Response):Promise<Result>{
  const data=await res.json();
  if(!res.ok||!['preview','applied'].includes(data.status)||data.branchId!==3||data.branchCode!=='CAMP_CAESAR'||
    data.effectiveFrom!=='2026-12-01'||data.before!==10||data.after!==0||data.gleemDecember!==10||data.november!==5)
      throw Error(data.error||'تعذر التحقق من الحالة');
  return data;
}
export default function CampDecemberFeePanel(){
  const [result,setResult]=useState<Result|null>(null);
  const [busy,setBusy]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const [error,setError]=useState('');
  const inFlight=useRef(false);
  async function preview(){
    if(inFlight.current)return;
    inFlight.current=true;setBusy(true);setResult(null);setConfirmed(false);setError('');
    try{setResult(await read(await fetch(endpoint,{cache:'no-store'})));}
    catch(e){setError(e instanceof Error?e.message:'تعذر عرض المعاينة');}
    finally{setBusy(false);inFlight.current=false;}
  }
  async function apply(){
    if(inFlight.current||!confirmed||result?.status!=='preview')return;
    inFlight.current=true;setBusy(true);setConfirmed(false);setResult(null);setError('');
    try{
      const data=await read(await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({confirmation:CAMP_FEE_CONFIRMATION})}));
      if(data.status!=='applied')throw Error('لم يتم تأكيد التطبيق؛ أعد تحميل المعاينة');
      setResult(data);
    }catch(e){setError((e instanceof Error?e.message:'تعذر تأكيد التطبيق')+' — أعد تحميل المعاينة قبل أي إعادة محاولة.');}
    finally{setBusy(false);inFlight.current=false;}
  }
  return <section aria-label="رسوم الإدارة في كامب شيزار" className="space-y-3 rounded-xl border border-border p-4">
    <h2 className="font-semibold">رسوم الإدارة — كامب شيزار</h2>
    <p className="text-sm">إلغاء رسوم الإدارة من 1 ديسمبر 2026 لهذا الفرع فقط، دون تغيير رواتب أو خصومات أو خزنة أو نسب شركاء.</p>
    <button type="button" disabled={busy} onClick={()=>void preview()} className="rounded border p-2 text-sm">معاينة رسوم الإدارة</button>
    {error&&<p role="alert" className="text-destructive">{error}</p>}
    {result&&<div className="space-y-2">
      <p>كامب شيزار من ديسمبر: {result.status==='applied'?'0% (تم الحفظ)':'10% ← 0%'}</p>
      <p>جليم من ديسمبر: 10% — بدون تغيير. نوفمبر وما قبله: 5% — بدون تغيير.</p>
      {result.status==='preview'?<>
        <label className="flex items-center gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> أوافق على تطبيق 0% في كامب فقط من ديسمبر</label>
        <button type="button" disabled={busy||!confirmed} onClick={()=>void apply()} className="rounded border p-2 text-sm disabled:opacity-50">تأكيد إلغاء رسوم الإدارة</button>
      </>:<p role="status">تم تسجيل إعداد كامب فقط. مرجع الإعداد: {result.managementFeeId}</p>}
    </div>}
  </section>;
}
