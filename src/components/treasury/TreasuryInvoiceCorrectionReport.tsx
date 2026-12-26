'use client';
import { useEffect, useRef, useState } from 'react';

type AuditRow = {
  risk: 'SAFE'|'MEDIUM'|'DANGER'; eventId: string; invoiceId: number; invoiceType:string; originalBranchId: number; originalBusinessDayId: number|null;
  occurredAt: string; disposition: string; reasonCode: string|null; actorDisplayName: string|null;
  replacementInvoiceId?:number; replacementVerified?:boolean; replacementEligible?:boolean;
  beforeTotal: number|null; afterTotal: number|null;
  versionBefore?:number|null;versionAfter?:number|null;versionLedgerStable?:boolean;versionNoMutation?:boolean;
};
type Result = {status:string; rows?:AuditRow[]; truncated?:boolean; recordedCount?:number; coverage?:{kind:string;invoiceTypes:string[];allInvoiceTypesCovered:boolean;historyBeforeWriterActivationCovered:boolean}; replacementLinksAvailable?:boolean};
const actions: Record<string,string>={edit:'تعديل',cancel:'إلغاء',refund:'رد مبلغ',reissue:'إعادة إصدار نسخة من نفس'};
const reasons: Record<string,string>={user_correction:'تصحيح فاتورة',unpaid_cancel:'إلغاء فاتورة غير مدفوعة',refund_confirmed:'رد مبلغ مؤكد',same_money_reissue:'تصحيح وإعادة إصدار بنفس التحصيل'};
const currency=new Intl.NumberFormat('ar-EG-u-nu-latn',{minimumFractionDigits:2,maximumFractionDigits:2});
const dates=new Intl.DateTimeFormat('ar-EG-u-nu-latn',{timeZone:'Africa/Cairo',dateStyle:'short',timeStyle:'short'});
export default function TreasuryInvoiceCorrectionReport({branchId}:{branchId:number}) {
  const [day,setDay]=useState(()=>{
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    return new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  });
  const [result,setResult]=useState<Result|null>(null);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>{setResult(null);return ()=>controller.current?.abort();},[branchId]);
  async function load() {
    controller.current?.abort();
    const request=new AbortController();
    controller.current=request;
    setResult(null);
    try {
      const q=new URLSearchParams({day,expectedBranchId:String(branchId)});
      const response=await fetch('/api/treasury/invoice-correction-audit?'+q,{signal:request.signal,cache:'no-store'});
      const next=await response.json();
      if (!request.signal.aborted) setResult(response.ok && next.status==='available' && next.branchId===branchId && next.date===day ? next : {status:'unavailable'});
    } catch { if (!request.signal.aborted) setResult({status:'unavailable'}); }
  }
  return <details dir="rtl" className="rounded-lg border p-3">
    <summary className="cursor-pointer font-semibold">تقرير مراجعة الفواتير آخر اليوم</summary>
    <p className="mt-2 text-sm">اختار تاريخ تنفيذ التعديل أو الإلغاء، حتى لو الفاتورة من يوم أقدم. الفواتير المعاد إدخالها مش مؤكدة من غير رابط موثّق.</p>
    <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void load();}}>
      <label className="grid text-sm">تاريخ الإجراء<input type="date" required value={day} onChange={e=>{controller.current?.abort();setDay(e.target.value);setResult(null);}} /></label>
      <button type="submit" className="rounded border px-3 py-2">عرض المراجعة</button>
    </form>
    {result?.status==='unavailable' && <p role="status">سجل المراجعة الموثّق مش متاح للنطاق ده.</p>}
    {result?.status==='available' && <div role="status" className="mt-3">
      <p className="text-xs">التقرير بيعرض فقط الإجراءات الموثّقة بعد تشغيل سجل المراجعة على فواتير نوع «مبيعات» (بغض النظر عن طريقة الدفع). الأنواع الأخرى والتعديلات القديمة غير مشمولة.</p>
      {!result.replacementLinksAvailable && <p>ربط الفواتير البديلة مش متاح في النسخة الحالية.</p>}
      {result.truncated && <p>معروض أحدث 200 حركة من {result.recordedCount} إجراء موثّق في اليوم؛ توزيع المخاطر أدناه للمعروض فقط.</p>}
      {!!result.rows?.length && <p>المعروض: {result.rows.length} · مؤكد {result.rows.filter(r=>r.risk==='SAFE').length} · للمراجعة {result.rows.filter(r=>r.risk==='MEDIUM').length} · يحتاج تدخل {result.rows.filter(r=>r.risk==='DANGER').length}</p>}
      {!result.rows?.length && <p>لا توجد إجراءات مسجّلة في النطاق المدعوم لليوم ده؛ ده مش تأكيد إن كل أنواع الفواتير خالية من التعديلات.</p>}
      <ul className="divide-y">{result.rows?.map(row=><li className="py-2" key={row.eventId}>
        <strong>{actions[row.disposition]} فاتورة <bdi>#{row.invoiceId}</bdi> ({row.invoiceType})</strong>
        <div>{dates.format(new Date(row.occurredAt))} · الفرع <bdi>#{row.originalBranchId}</bdi>
          {row.originalBusinessDayId!=null && <> · يوم العمل الأصلي <bdi>#{row.originalBusinessDayId}</bdi></>}</div>
        <div>{row.risk==='SAFE'?(row.disposition==='reissue'?'إعادة إصدار موثقة بنفس رقم الفاتورة والتحصيل والدفتر وقت التنفيذ':row.replacementVerified?'إعادة إدخال مرتبطة بتحصيل مثبت':'رد مبلغ موثّق'):row.risk==='DANGER'?'يحتاج مراجعة عاجلة، مش اتهام':'الأدلة لسه مش كاملة'}</div>
        {row.disposition==='reissue' && <div>النسخة: <bdi>{row.versionBefore ?? '—'} → {row.versionAfter ?? '—'}</bdi> · نفس رقم الفاتورة
          {row.versionNoMutation?' · لا تعديل للبيانات أو التحصيل':row.versionLedgerStable?' · تصحيح مع دفتر ثابت':' · تغييرات تحتاج مطابقة المستحقات'}</div>}
        {row.replacementInvoiceId!=null && <div>الفاتورة البديلة: <bdi>#{row.replacementInvoiceId}</bdi>{!row.replacementVerified && ' · التحصيل الحالي غير مثبت'}</div>}
        {row.replacementEligible && <a className="underline" href={'/income/pos?replacementCorrectionEventId='+encodeURIComponent(row.eventId)}>فتح إعادة الإدخال الموثّقة</a>}
        <div>المنفّذ: {row.actorDisplayName || 'غير مسجّل'} · السبب: {reasons[row.reasonCode||''] || 'غير متاح'}</div>
        <div>قبل: {row.beforeTotal==null?'غير متاح':currency.format(row.beforeTotal)+' ج.م'} · بعد: {row.afterTotal==null?'غير متاح':currency.format(row.afterTotal)+' ج.م'}</div>
      </li>)}</ul>
    </div>}
  </details>;
}
