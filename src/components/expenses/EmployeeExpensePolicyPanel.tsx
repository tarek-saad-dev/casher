'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmployeeExpensePolicyControl } from '@/components/hr/EmployeeExpensePolicyControl';

type EmployeeChoice = { id: number; name: string; categoryId: number | null };

type Props = {
  selectedCategoryId: number | null;
  verifiedEmployeeId?: number | null;
  onPolicyChanged?: (employeeId: number) => void;
};

function choices(value: unknown): EmployeeChoice[] {
  if (!Array.isArray(value)) throw new Error('تعذر تحميل الموظفين');
  const result: EmployeeChoice[] = [];
  const seen = new Set<number>();
  for (const row of value) {
    if (!row || typeof row !== 'object' || !Number.isSafeInteger(row.EmpID) || row.EmpID <= 0 ||
        typeof row.EmpName !== 'string' || !row.EmpName.trim() ||
        row.isActive === false || row.isActive === 0) continue;
    if (seen.has(row.EmpID)) throw new Error('تعذر تحديد الموظفين بشكل واضح');
    seen.add(row.EmpID);
    result.push({ id: row.EmpID, name: row.EmpName.trim(),
      categoryId: Number.isSafeInteger(row.AdvanceExpINID) && row.AdvanceExpINID > 0 ? row.AdvanceExpINID : null });
  }
  return result;
}

/** Independent management panel: never changes the expense category, amount or submission. */
export default function EmployeeExpensePolicyPanel({ selectedCategoryId, verifiedEmployeeId, onPolicyChanged }: Props) {
  const [open, setOpen] = useState(false);
  const [suggestion, setSuggestion] = useState<{categoryId:number|null; employeeId:number|null}>({categoryId:null,employeeId:null});
  const [employees, setEmployees] = useState<EmployeeChoice[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  function toggle() {
    if (!open) {
      setSuggestion({categoryId:selectedCategoryId, employeeId:verifiedEmployeeId??null});
      setSelected(null);
      setEmployees([]);
      setLoading(true);
      setError('');
    }
    setOpen(v=>!v);
  }

  useEffect(()=>{
    if (!open) return;
    const controller = new AbortController();
    fetch('/api/employees',{cache:'no-store',signal:controller.signal})
      .then(async response=>{
        if(!response.ok)throw new Error('تعذر تحميل الموظفين');
        const list=choices(await response.json());
        if(controller.signal.aborted)return;
        const exact=suggestion.employeeId!==null
          ? list.filter(e=>e.id===suggestion.employeeId)
          : suggestion.categoryId!==null ? list.filter(e=>e.categoryId===suggestion.categoryId) : [];
        setEmployees(list);
        setSelected(exact.length===1 ? exact[0].id : null);
      })
      .catch(()=>{if(!controller.signal.aborted)setError('تعذر تحميل الموظفين. اقفل القسم وافتحه للمحاولة تاني.');})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[open,suggestion]);

  return (
    <section className="min-w-0 rounded-lg border border-border bg-background">
      <Button type="button" variant="ghost" className="h-auto min-h-10 w-full justify-between gap-2 whitespace-normal px-3 py-2 text-start" aria-expanded={open} onClick={toggle}>
        <span className="flex min-w-0 items-center gap-2 text-sm font-semibold"><ShieldCheck className="h-4 w-4 shrink-0"/>التحكم في مصروفات الموظفين</span>
        <ChevronDown className={'h-4 w-4 shrink-0 transition-transform '+(open?'rotate-180':'')} />
      </Button>
      {open && <div className="space-y-2 border-t border-border p-3">
        {loading ? <p role="status" className="text-xs text-muted-foreground">جاري تحميل الموظفين…</p> :
          error ? <p role="alert" className="text-sm text-destructive">{error}</p> :
          <>
            <label htmlFor="expense-policy-employee" className="block text-xs font-medium">الموظف لتعديل سياسة المصروفات</label>
            <select id="expense-policy-employee" className="min-h-10 w-full rounded-md border border-border bg-background p-2 text-sm" value={selected??''}
              onChange={e=>setSelected(employees.find(emp=>String(emp.id)===e.target.value)?.id??null)}>
              <option value="">اختر الموظف</option>
              {employees.map(emp=><option key={emp.id} value={emp.id}>{emp.name}{employees.filter(e=>e.name===emp.name).length>1 ? ' (#'+emp.id+')' : ''}</option>)}
            </select>
            {employees.length===0 && <p className="text-xs text-muted-foreground">لا يوجد موظفون نشطون.</p>}
            {selected!==null && <EmployeeExpensePolicyControl key={selected} employeeId={selected} onPolicyChanged={onPolicyChanged}/>}
          </>}
      </div>}
    </section>
  );
}
