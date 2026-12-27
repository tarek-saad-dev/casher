'use client';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

type Policy={employeeId:number;allowExpenses:boolean};
export function EmployeeExpensePolicyControl({employeeId,onPolicyChanged}:{employeeId:number;onPolicyChanged?:(employeeId:number)=>void}){
  const [policy,setPolicy]=useState<Policy|null>(null),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const endpoint=`/api/admin/employees/${employeeId}/expense-policy`;
  useEffect(()=>{
    const abort=new AbortController();
    setLoading(true);setPolicy(null);setError('');
    fetch(endpoint,{cache:'no-store',signal:abort.signal}).then(async res=>{
      const data=await res.json();
      if(!res.ok||data.employeeId!==employeeId||typeof data.allowExpenses!=='boolean')throw new Error(data.error||'تعذر تحميل سياسة المصروفات');
      if(!abort.signal.aborted)setPolicy(data);
    }).catch(e=>{if(!abort.signal.aborted)setError(e.message||'تعذر تحميل سياسة المصروفات');})
      .finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    return ()=>abort.abort();
  },[endpoint,employeeId]);
  async function toggle(){
    if(!policy||saving)return;
    setSaving(true);setError('');
    try{
      const res=await fetch(endpoint,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({allowExpenses:!policy.allowExpenses})});
      const data=await res.json();
      if(!res.ok||data.employeeId!==employeeId||typeof data.allowExpenses!=='boolean')throw new Error(data.error||'تعذر حفظ السياسة');
      setPolicy(data);
      onPolicyChanged?.(employeeId);
    }catch(e){setError(e instanceof Error?e.message:'تعذر حفظ السياسة');}
    finally{setSaving(false);}
  }
  return <section className="rounded-lg border border-border p-3 space-y-2" dir="rtl">
    <h3 className="font-semibold text-sm">السماح بالمصروفات</h3>
    <p className="text-xs text-muted-foreground">عند الإيقاف لا يمكن تسجيل أي مصروف جديد على هذا الموظف. لا تتغير مصروفاته السابقة.</p>
    {loading?<p className="text-xs text-muted-foreground">جاري تحميل السياسة…</p>:policy&&
      <div className="flex flex-wrap items-center gap-3">
        <span className={policy.allowExpenses?'text-success text-sm':'text-destructive text-sm'}>{policy.allowExpenses?'مسموح بالمصروفات':'المصروفات موقوفة'}</span>
        <Button type="button" size="sm" variant={policy.allowExpenses?'destructive':'outline'} disabled={saving} onClick={()=>void toggle()}>
          {saving?'جاري الحفظ…':policy.allowExpenses?'إيقاف المصروفات':'السماح بالمصروفات'}
        </Button>
      </div>}
    {error&&<p role="alert" className="text-destructive text-xs">{error}</p>}
  </section>;
}
