'use client';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';

import { useEffect, useState, useRef } from 'react';
import { ArrowLeftRight, CalendarDays, Loader2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { nextCarryoverMonth, type CarryoverPreview } from '@/lib/hr/employeeMonthCarryover';
import { getCairoCalendarDate } from '@/lib/businessDate';

type Preview={empName:string;sourceBalance:number;destinationBalance:number;projection:CarryoverPreview|null;executionEnabled:boolean;options?:{postingId:number;invoiceId:number;date:string;remainingMinor:number}[];selectedRemainingMinor?:number;moves?:{moveId:number;creditPostingId:number;sourceMonth:string;destinationMonth:string;amountMinor:number;canReverse:boolean}[]};
type Props={
  open:boolean;onClose:()=>void;onSuccess:(message:string)=>void;defaultMonth:string;defaultEmpId:number|null;defaultBranchId:number|null;
  employees:{EmpID:number;EmpName:string}[];
  branches:{branchId:number;branchName:string}[];
  productEligibleBranchIds?:number[];
};
import { formatLedgerMoney, ledgerDisplayText } from './employee-ledger-display';
const fmt=(n:number)=>formatLedgerMoney(n)+' ج.م';

export default function EmployeeMonthCarryoverModal({open,onClose,onSuccess,defaultMonth,defaultEmpId,defaultBranchId,employees,branches,productEligibleBranchIds=[]}:Props) {
  const [source,setSource]=useState(defaultMonth);
  const [destination,setDestination]=useState(nextCarryoverMonth(defaultMonth));
  const [employee,setEmployee]=useState('');
  const [branch,setBranch]=useState('');
  const [purpose,setPurpose]=useState<'ordinary'|'product'>('ordinary');
  const [posting,setPosting]=useState('');
  const [mode,setMode]=useState<'full'|'partial'>('full');
  const [amount,setAmount]=useState('');
  const [preview,setPreview]=useState<Preview|null>(null);
  const [loading,setLoading]=useState(false);
  const [submitting,setSubmitting]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const [reverseMove,setReverseMove]=useState<number|null>(null);
  const [reverseReason,setReverseReason]=useState('');
  const requestKey=useRef<string|null>(null);
  const executing=useRef(false);
  const [error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  function invalidate(){setReverseMove(null);setReverseReason('');requestKey.current=null;setConfirmed(false);active.current?.abort();active.current=null;setLoading(false);setPreview(null);setError('');}
  useEffect(()=>{
    if(!open) return;
    setSource(defaultMonth);setDestination(nextCarryoverMonth(defaultMonth));
    setEmployee(defaultEmpId?String(defaultEmpId):'');
    setBranch(defaultBranchId?String(defaultBranchId):'');
    setPurpose('ordinary');setPosting('');setMode('full');setAmount('');setPreview(null);setError('');setLoading(false);
    return ()=>{active.current?.abort();active.current=null;};
  },[open,defaultMonth,defaultEmpId,defaultBranchId]);
  const productEligible=!UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&productEligibleBranchIds.includes(Number(branch));
  const valid=Boolean((purpose!=='product'||productEligible)&&employee&&branch&&source&&destination>source&&source<=getCairoCalendarDate().slice(0,7)&&
    (mode==='full'||(Number.isFinite(Number(amount))&&Number(amount)>0)));
  async function loadPreview(){
    if(!valid)return;
    invalidate();
    const controller=new AbortController();active.current=controller;
    setLoading(true);
    const q=new URLSearchParams({empId:employee,branchId:branch,sourceMonth:source,destinationMonth:destination});
    if(mode==='partial')q.set('amount',amount);
    if(purpose==='product'){q.set('purpose','product');if(posting)q.set('creditPostingId',posting);}
    try {
      const res=await fetch('/api/admin/hr/employee-ledger/month-carryover?'+q,{signal:controller.signal,cache:'no-store'});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error||'تعذر تحميل المعاينة');
      if(active.current===controller){requestKey.current=crypto.randomUUID();setPreview(data);}
    }catch(e){if(!controller.signal.aborted&&active.current===controller)setError(e instanceof Error?e.message:'تعذر تحميل المعاينة');}
    finally{if(active.current===controller){active.current=null;setLoading(false);}}
  }
  async function execute(){
    if(executing.current||!confirmed||!preview?.projection||!preview.executionEnabled||!requestKey.current)return;
    executing.current=true;setSubmitting(true);setError('');
    try{
      const res=await fetch('/api/admin/hr/employee-ledger/month-carryover',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({empId:Number(employee),branchId:Number(branch),sourceMonth:source,destinationMonth:destination,amount:preview.projection.amount,expectedSourceBalance:preview.sourceBalance,expectedDestinationBalance:preview.destinationBalance,requestKey:requestKey.current,...(purpose==='product'?{purpose:'product',creditPostingId:Number(posting),expectedRemainingMinor:preview.selectedRemainingMinor,reason:'ترحيل مستحق تارجت المنتجات'}:{})})});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error||'تعذر الترحيل');
      onSuccess('تم ترحيل '+fmt(data.amount)+' من '+source+' إلى '+destination+' — قيدان مرتبطان دون حركة خزنة');
      onClose();
    }catch(e){setError(e instanceof Error?e.message:'تعذر التحقق من نتيجة العملية؛ أعد التأكيد بنفس المعاينة');}
    finally{executing.current=false;setSubmitting(false);}
  }
  async function executeReverse(){
    const m=preview?.moves?.find(x=>x.moveId===reverseMove);
    if(!m||!m.canReverse||!preview?.executionEnabled||executing.current||!confirmed||reverseReason.trim().length<3||!requestKey.current)return;
    executing.current=true;setSubmitting(true);setError('');
    try{const res=await fetch('/api/admin/hr/employee-ledger/month-carryover',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({purpose:'product',empId:Number(employee),branchId:Number(branch),...m,originalMoveId:m.moveId,requestKey:requestKey.current,reason:reverseReason.trim()})});const data=await res.json();if(!res.ok)throw Error(data.error||'تعذر عكس الترحيل');onSuccess('تم عكس ترحيل تارجت المنتجات بقيدين مرتبطين دون خزنة');onClose();}catch(e){setError(e instanceof Error?e.message:'تعذر التحقق من العكس');}finally{executing.current=false;setSubmitting(false);}
  }
  return <Dialog open={open} onOpenChange={value=>{if(!value&&!executing.current)onClose();}}>
    <DialogContent dir="rtl" className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><ArrowLeftRight className="size-5 text-primary"/> ترحيل رصيد موظف بين الشهور</DialogTitle>
        <DialogDescription>حدد الفترة والموظف، وراجع أثر الترحيل على الشهرين قبل التنفيذ.</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <fieldset disabled={submitting} className="min-w-0 space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm"><span className="font-semibold">1. من شهر</span>
            <Input type="month" lang="en" dir="ltr" aria-label="شهر المصدر" max={getCairoCalendarDate().slice(0,7)} value={source}
              onChange={e=>{invalidate();setPosting('');setSource(e.target.value);if(/^\d{4}-\d{2}$/.test(e.target.value))try{setDestination(nextCarryoverMonth(e.target.value));}catch{setDestination('');}}}/>
          </label>
          <div className="space-y-1 text-sm"><label className="font-semibold">2. الموظف</label>
            <Select disabled={submitting} value={employee} onValueChange={v=>{invalidate();setPosting('');setEmployee(v);}}>
              <SelectTrigger aria-label="اختيار الموظف"><SelectValue placeholder="اختر الموظف"/></SelectTrigger>
              <SelectContent>{employees.map(e=><SelectItem key={e.EmpID} value={String(e.EmpID)}>{ledgerDisplayText(e.EmpName)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1 text-sm"><label className="font-semibold">3. فرع الرصيد</label>
            <Select disabled={submitting} value={branch} onValueChange={v=>{invalidate();setPosting('');setPurpose('ordinary');setBranch(v);}}>
              <SelectTrigger aria-label="اختيار الفرع"><SelectValue placeholder="اختر الفرع"/></SelectTrigger>
              <SelectContent>{branches.map(b=><SelectItem key={b.branchId} value={String(b.branchId)}>{ledgerDisplayText(b.branchName)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <label className="space-y-1 text-sm"><span className="font-semibold">4. إلى شهر</span>
            <Input type="month" lang="en" dir="ltr" aria-label="شهر الوجهة" value={destination}
              onChange={e=>{invalidate();setPosting('');setDestination(e.target.value);}}/>
          </label>
        </div>
        {productEligible&&<div className="grid grid-cols-2 gap-2"><Button type="button" variant={purpose==='ordinary'?'default':'outline'} onClick={()=>{invalidate();setPurpose('ordinary');setPosting('');}}>الرصيد العادي</Button><Button type="button" variant={purpose==='product'?'default':'outline'} onClick={()=>{invalidate();setPurpose('product');setPosting('');}}>تارجت منتجات</Button></div>}
        <div className="space-y-2 rounded-xl border border-border p-3">
          <p className="text-sm font-semibold">المبلغ المراد ترحيله</p>
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant={mode==='full'?'default':'outline'} onClick={()=>{invalidate();setMode('full');}}>كل الرصيد</Button>
            <Button type="button" variant={mode==='partial'?'default':'outline'} onClick={()=>{invalidate();setMode('partial');}}>مبلغ محدد</Button>
          </div>
          {mode==='partial'&&<Input aria-label="مبلغ الترحيل" type="number" lang="en" dir="ltr" inputMode="decimal" min="0.01" step="0.01" value={amount} placeholder="المبلغ بالجنيه" onChange={e=>{invalidate();setAmount(e.target.value);}}/>}
        </div>
        </fieldset>
        {error&&<p role="alert" className="rounded-lg bg-destructive-soft p-3 text-sm text-destructive">{ledgerDisplayText(error)}</p>}
        <Button type="button" disabled={!valid||loading||submitting} className="w-full gap-2" onClick={()=>void loadPreview()}>
          {loading?<Loader2 className="size-4 animate-spin"/>:<CalendarDays className="size-4"/>} معاينة الترحيل
        </Button>
        {preview&&<div className="space-y-3 rounded-xl border border-border p-3">
          <p className="text-sm font-bold">{ledgerDisplayText(preview.empName)} — أثر الترحيل</p>
          {purpose==='product'&&<div className="space-y-2"><p className="text-sm font-semibold">اختر مستحق فاتورة المنتجات الأصلية ثم أعد المعاينة.</p>{preview.options?.map(o=><Button key={o.postingId} type="button" className="h-auto min-h-9 w-full whitespace-normal break-words" variant={posting===String(o.postingId)?'default':'outline'} onClick={()=>{invalidate();setPosting(String(o.postingId));}}>فاتورة #{o.invoiceId} · {ledgerDisplayText(o.date)} · {fmt(o.remainingMinor/100)}</Button>)}</div>}
          {purpose==='product'&&!!preview.moves?.length&&<div className="space-y-2 rounded border p-2"><p className="font-semibold">ترحيلات منتجات قائمة</p>{preview.moves.map(m=><Button key={m.moveId} type="button" className="h-auto min-h-9 w-full whitespace-normal break-words" disabled={!m.canReverse||submitting||!preview.executionEnabled} variant={reverseMove===m.moveId?'default':'outline'} onClick={()=>{setReverseMove(m.moveId);setConfirmed(false);setReverseReason('');requestKey.current=crypto.randomUUID();}}>عكس #{m.moveId} · {fmt(m.amountMinor/100)}</Button>)}{reverseMove!==null&&<><Input value={reverseReason} onChange={e=>{setReverseReason(e.target.value);setConfirmed(false);}} placeholder="سبب العكس"/><label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> أؤكد عكس ترحيل المنتجات دون حركة نقدية</label><Button type="button" disabled={!confirmed||reverseReason.trim().length<3||submitting} onClick={()=>void executeReverse()}>تأكيد العكس</Button></>}</div>}
          {!preview.projection?<p className="text-sm text-warning">لا يوجد رصيد موجب متاح للترحيل في الشهر والفرع المحددين.</p>:<>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-2 rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">الشهر القديم · {source}</p>
                <p className="text-sm font-semibold text-destructive">− {fmt(preview.projection.amount)}</p>
                <p className="text-xs text-muted-foreground">قبل: {fmt(preview.projection.sourceBefore)}</p>
                <p className="text-sm font-bold">بعد: {fmt(preview.projection.sourceAfter)}</p>
              </div>
              <div className="space-y-2 rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">الشهر الجديد · {destination}</p>
                <p className="text-sm font-semibold text-success">+ {fmt(preview.projection.amount)}</p>
                <p className="text-xs text-muted-foreground">قبل: {fmt(preview.projection.destinationBefore)}</p>
                <p className="text-sm font-bold">بعد: {fmt(preview.projection.destinationAfter)}</p>
              </div>
            </div>
            <p className="rounded-lg bg-muted p-2 text-sm">إجمالي الرصيد لا يتغير: {fmt(preview.projection.totalAfter)}</p>
            <p className="text-xs text-muted-foreground">تسجيل مصروف دفتري في المصدر وإيراد دفتري في الوجهة فقط، دون خروج أو دخول نقدية فعلية أو تغيير إيراد المبيعات.</p>
          {preview.executionEnabled?<>
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={submitting} onChange={e=>setConfirmed(e.target.checked)} className="mt-1"/> أؤكد نقل الرصيد بين الشهرين بالقيمة الموضحة دون حركة خزنة.</label>
              <Button type="button" className="w-full gap-2" disabled={reverseMove!==null||!confirmed||submitting} onClick={()=>void execute()}>{submitting&&<Loader2 className="size-4 animate-spin"/>} تأكيد ترحيل المستحقات</Button>
            </>:<p className="text-sm text-warning">دفتر الموظفين غير مفعّل للتسجيل.</p>}
          </>}
        </div>}
      </div>
    </DialogContent>
  </Dialog>;
}
