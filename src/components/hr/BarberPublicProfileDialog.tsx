'use client';

import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import PublicProfileEditor from '@/components/admin/PublicProfileEditor';

type BranchOption = { branchId:number; branchName:string; shortName:string|null };

export default function BarberPublicProfileDialog({ employee, onClose }: {
  employee: { EmpID:number; EmpName:string }; onClose:()=>void;
}) {
  const [branches,setBranches]=useState<BranchOption[]>([]);
  const [chosen,setChosen]=useState<number|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    void (async()=>{
      try {
        const response=await fetch('/api/admin/branches',{credentials:'same-origin',cache:'no-store',signal:controller.signal});
        const data=await response.json();
        if(!response.ok||!data.ok)throw new Error(data.error||'تعذر تحميل الفروع');
        if(!controller.signal.aborted)setBranches(Array.isArray(data.branches)?data.branches:[]);
      }catch(err){if(!controller.signal.aborted)setError(err instanceof Error?err.message:'تعذر الاتصال');}
      finally{if(!controller.signal.aborted)setLoading(false);}
    })();
    return()=>controller.abort();
  },[]);
  return <Dialog open onOpenChange={open=>{if(!open)onClose();}}>
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" dir="rtl">
      <DialogHeader>
        <DialogTitle>الملف العام — {employee.EmpName}</DialogTitle>
        <DialogDescription>اختر فرعًا معيّنًا فيه الحلاق للحجز العام. التعديلات لا تؤثر على التعيينات أو الأجر.</DialogDescription>
      </DialogHeader>
      {loading&&<p role="status">جاري تحميل الفروع…</p>}
      {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
      {!loading&&!error&&<label className="grid gap-1 text-sm">الفرع
        <select className="w-full rounded-md border bg-background p-2" value={chosen??''} onChange={e=>{
          if(chosen!==null&&!window.confirm('تغيير الفرع يتجاهل أي تعديلات غير محفوظة. متابعة؟'))return;
          setChosen(e.target.value?Number(e.target.value):null);
        }}>
          <option value="">اختر الفرع</option>
          {branches.map(b=><option key={b.branchId} value={b.branchId}>{b.shortName||b.branchName}</option>)}
        </select>
      </label>}
      {chosen!==null&&<PublicProfileEditor key={chosen+':'+employee.EmpID} branchId={chosen} empId={employee.EmpID}/>}
    </DialogContent>
  </Dialog>;
}
