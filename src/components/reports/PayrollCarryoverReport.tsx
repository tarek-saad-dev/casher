'use client';

import React, { useEffect,useState } from 'react';
import { ArrowLeftRight, Loader2 } from 'lucide-react';
import type { CarryoverReport,CarryoverReportDirection } from '@/lib/hr/employeeMonthCarryoverReport';

const fmt=(n:number)=>new Intl.NumberFormat('ar-EG',{minimumFractionDigits:2,maximumFractionDigits:2}).format(n)+' ج.م';

export default function PayrollCarryoverReport({from,to,direction}:{from:string;to:string;direction:CarryoverReportDirection}){
  const [report,setReport]=useState<CarryoverReport|null>(null);
  const [status,setStatus]=useState<'loading'|'ready'|'denied'|'error'>('loading');
  useEffect(()=>{
    const controller=new AbortController();
    setReport(null);setStatus('loading');
    const q=new URLSearchParams({from,to,direction});
    void (async()=>{
      try{
        const response=await fetch('/api/reports/payroll-carryover?'+q,{signal:controller.signal,cache:'no-store'});
        if(controller.signal.aborted)return;
        if(response.status===401||response.status===403){setStatus('denied');return;}
        if(!response.ok)throw Error('تعذر تحميل الترحيلات');
        const data:CarryoverReport=await response.json();
        if(!controller.signal.aborted){setReport(data);setStatus('ready');}
      }catch{if(!controller.signal.aborted)setStatus('error');}
    })();
    return ()=>controller.abort();
  },[from,to,direction]);
  if(status==='denied')return null;
  const label=direction==='debit'?'مصروف دفتري — ترحيل مستحقات':'إيراد دفتري — رصيد مرحّل';
  const matching=report?.from===from&&report?.to===to&&report?.direction===direction?report:null;
  return <section dir="rtl" className="rounded-xl border border-border bg-card p-4 space-y-3" aria-label={label}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="flex items-center gap-2 font-bold"><ArrowLeftRight className="size-4 text-primary"/>{label}</h2>
        <p className="text-xs text-muted-foreground mt-1">قيود ترحيل غير نقدية — لا تدخل في إجمالي حركة الخزنة أو الربح التشغيلي.</p>
      </div>
      {matching&&<div className="text-start"><p className="text-xs text-muted-foreground">إجمالي القيود في هذا الاتجاه</p>
        <p className="font-mono text-xl font-bold tabular-nums" dir="ltr">{fmt(matching.total)}</p></div>}
    </div>
    {status==='error'&&<p role="alert" className="text-sm text-destructive">تعذر تحميل الترحيلات الدفترية. أعد تحميل الصفحة.</p>}
    {status==='loading'&&<p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin"/>تحميل الترحيلات</p>}
    {matching&&matching.rows.length===0&&<p className="text-sm text-muted-foreground">لا توجد قيود ترحيل في الفترة المحددة.</p>}
    {matching&&matching.rows.length>0&&<details>
      <summary className="cursor-pointer text-sm font-medium text-primary">عرض تفاصيل {matching.rows.length} قيد</summary>
      <div className="overflow-x-auto mt-3">
        <table className="w-full min-w-[560px] text-sm">
          <thead><tr className="border-b border-border text-muted-foreground">
            {['التاريخ','الموظف','الفرع','نوع القيد','المبلغ','المرجع'].map(t=><th key={t} className="p-2 text-start">{t}</th>)}
          </tr></thead>
          <tbody>{matching.rows.map(r=><tr key={r.id} className="border-b border-border last:border-0">
            <td className="p-2 font-mono">{r.date}</td><td className="p-2">{r.employeeName}</td><td className="p-2">{r.branchName}</td>
            <td className="p-2">{r.reversedEntry?'عكس ترحيل':direction==='credit'?'ترحيل وارد':'ترحيل صادر'}</td>
            <td className="p-2 font-mono whitespace-nowrap">{fmt(r.amount)}</td>
            <td className="p-2 text-xs font-mono break-all" dir="ltr">{r.reference}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>}
  </section>;
}
