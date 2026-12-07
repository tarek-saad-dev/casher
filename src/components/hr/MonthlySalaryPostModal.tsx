'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Loader2, CalendarDays, AlertTriangle } from 'lucide-react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';

const fmt = (n: number) =>
  new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

interface MonthlyEmployeeOption {
  EmpID: number;
  EmpName: string;
  PayrollMethod?: string | null;
  SalaryType?: string | null;
  BaseSalary?: number | null;
}

interface PreviewRow {
  empId: number;
  empName: string;
  amount: number;
  status: string;
  existingLedgerEntryId: number | null;
  existingAmount: number | null;
  notes: string;
  error?: string;
}

interface PostResponse {
  success: boolean;
  branchId: number;
  branchName?: string;
  dryRun: boolean;
  month: string;
  postingDate: string;
  totalAmount: number;
  counts: {
    eligible: number;
    inserted: number;
    updated: number;
    alreadyPosted: number;
    skipped: number;
    errors: number;
  };
  rows: PreviewRow[];
  error?: string;
}

interface MonthlySalaryPostModalProps {
  open: boolean;
  onClose: () => void;
  defaultMonth: string;
  dualWriteEnabled: boolean;
  onSuccess: (message: string) => void;
}

function lastDayOfMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m, 0);
  return `${y}-${String(m).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function statusLabel(status: string): string {
  const map: Record<string, string> = {
    new: 'جديد',
    alreadyPosted: 'موجود',
    willUpdate: 'سيتم التحديث',
    skipped: 'مستثنى',
    error: 'خطأ',
  };
  return map[status] ?? status;
}

function isMonthlyEmployee(emp: MonthlyEmployeeOption): boolean {
  if (emp.PayrollMethod === 'monthly') return true;
  if (!emp.PayrollMethod && emp.SalaryType === 'monthly') return true;
  return false;
}

export default function MonthlySalaryPostModal({
  open,
  onClose,
  defaultMonth,
  dualWriteEnabled,
  onSuccess,
}: MonthlySalaryPostModalProps) {
  const [month, setMonth] = useState(defaultMonth);
  const [postingDate, setPostingDate] = useState(lastDayOfMonth(defaultMonth));
  const [empScope, setEmpScope] = useState<'all' | 'one'>('all');
  const [empId, setEmpId] = useState('');
  const [employees, setEmployees] = useState<MonthlyEmployeeOption[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [employeesError, setEmployeesError] = useState('');
  const [employeesLoading, setEmployeesLoading] = useState(false);
  const [employeeAttempt, setEmployeeAttempt] = useState(0);
  const lock = useRef(false);
  const previewAbort = useRef<AbortController | null>(null);
  const scope = useMemo(() => ({ open, defaultMonth, month, postingDate, empScope, empId }), [open, defaultMonth, month, postingDate, empScope, empId]);
  const [review, setReview] = useState<{ scope: typeof scope; data: PostResponse } | null>(null);
  const [outcome, setOutcome] = useState<{ scope: typeof scope; data: PostResponse } | null>(null);
  const preview = review?.scope === scope ? review.data : null;
  const result = outcome?.scope === scope ? outcome.data : null;
  const busy = loadingPreview || applying;
  const monthlyEmployees = employees.filter(e => isMonthlyEmployee(e) && (e.BaseSalary ?? 0) > 0);
  const validSelection = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) &&
    /^\d{4}-\d{2}-\d{2}$/.test(postingDate) && postingDate.startsWith(month + '-') &&
    (empScope === 'all' || monthlyEmployees.some(e => String(e.EmpID) === empId));

  useEffect(() => {
    if (!open) return;
    setMonth(defaultMonth);
    setPostingDate(lastDayOfMonth(defaultMonth));
    setEmpScope('all');
    setEmpId('');
    setReview(null);
    setOutcome(null);
    setError('');
  }, [open, defaultMonth]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setEmployees([]);
    setEmployeesError('');
    setEmployeesLoading(true);
    void (async () => {
      try {
        const res = await fetch('/api/employees', { signal: controller.signal, cache: 'no-store' });
        const data = await res.json();
        if (!res.ok || !Array.isArray(data)) throw new Error('تعذر تحميل قائمة الموظفين');
        if (!controller.signal.aborted) setEmployees(data);
      } catch (e) {
        if (!controller.signal.aborted) setEmployeesError(e instanceof Error ? e.message : 'تعذر تحميل قائمة الموظفين');
      } finally {
        if (!controller.signal.aborted) setEmployeesLoading(false);
      }
    })();
    return () => controller.abort();
  }, [open, employeeAttempt]);

  useEffect(() => () => {
    previewAbort.current?.abort();
  }, [scope]);

  const changeSelection = (change: () => void) => {
    if (lock.current) return;
    setReview(null);
    setOutcome(null);
    setError('');
    change();
  };

  const callPost = async (dryRun: boolean, reviewedBranch?: number, signal?: AbortSignal) => {
    const body: Record<string, unknown> = { month, postingDate, dryRun };
    if (empScope === 'one' && empId) body.empId = parseInt(empId, 10);
    if (!dryRun) body.confirmedLedgerBranchId = reviewedBranch;

    const res = await fetch('/api/admin/hr/employee-ledger/monthly-salary/post', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const data: PostResponse = await res.json();
    if (!res.ok) throw new Error(data.error ?? 'فشل الترحيل');
    if (data.success !== true || data.dryRun !== dryRun || data.month !== month || data.postingDate !== postingDate ||
        !Number.isInteger(data.branchId) || data.branchId <= 0 ||
        (!dryRun && data.branchId !== reviewedBranch) || !Number.isFinite(data.totalAmount) ||
        !data.counts || !['eligible', 'inserted', 'updated', 'alreadyPosted', 'skipped', 'errors'].every(key => {
          const count = data.counts[key as keyof PostResponse['counts']];
          return Number.isInteger(count) && count >= 0;
        }) || !Array.isArray(data.rows) || !data.rows.every(row => row && Number.isInteger(row.empId) &&
          typeof row.empName === 'string' && Number.isFinite(row.amount) &&
          ['new', 'alreadyPosted', 'willUpdate', 'skipped', 'error'].includes(row.status) &&
          (empScope !== 'one' || row.empId === Number(empId)))) {
      throw new Error('تعذر التحقق من نتيجة الترحيل للاختيار الحالي');
    }
    return data;
  };

  const handlePreview = async () => {
    if (lock.current || !open || !dualWriteEnabled || !validSelection) return;
    lock.current = true;
    const controller = new AbortController();
    previewAbort.current = controller;
    setLoadingPreview(true);
    setError('');
    setReview(null);
    setOutcome(null);
    try {
      const data = await callPost(true, undefined, controller.signal);
      if (!controller.signal.aborted) setReview({ scope, data });
    } catch (e: unknown) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'فشل المعاينة');
    } finally {
      if (previewAbort.current === controller) {
        previewAbort.current = null;
        lock.current = false;
        setLoadingPreview(false);
      }
    }
  };

  const handleApply = async () => {
    if (lock.current || !open || !dualWriteEnabled || !validSelection || !preview ||
        preview.counts.errors > 0 || preview.rows.some(row => row.status === 'error') ||
        preview.counts.inserted + preview.counts.updated === 0) return;
    lock.current = true;
    setApplying(true);
    setError('');
    setReview(null);
    try {
      const data = await callPost(false, preview.branchId);
      setOutcome({ scope, data });
      const parts: string[] = [];
      if (data.counts.inserted > 0) parts.push(`إضافة ${data.counts.inserted}`);
      if (data.counts.updated > 0) parts.push(`تحديث ${data.counts.updated}`);
      if (data.counts.alreadyPosted > 0) parts.push(`${data.counts.alreadyPosted} موجود مسبقاً`);
      if (data.counts.errors > 0 || data.rows.some(row => row.status === 'error')) {
        setError('انتهى الترحيل مع أخطاء لبعض الموظفين. راجع التفاصيل وأعد المعاينة قبل أي محاولة جديدة.');
        // Refresh parent after confirmed writes, even when the result is partial.
        if (data.counts.inserted + data.counts.updated > 0) onSuccess(`ترحيل جزئي — ${parts.join(' · ')} — توجد أخطاء تحتاج مراجعة`);
        return;
      }
      onSuccess(parts.length > 0 ? `تم ترحيل الرواتب الشهرية — ${parts.join(' · ')}` : 'لا توجد قيود جديدة للترحيل');
      onClose();
    } catch (e: unknown) {
      setError((e instanceof Error ? e.message : 'فشل التنفيذ') + ' — راجع الدفتر وأعد المعاينة قبل المحاولة مرة أخرى.');
    } finally {
      lock.current = false;
      setApplying(false);
    }
  };

  const display = result ?? preview;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && !lock.current) onClose(); }}>
      <DialogContent className="bg-popover border-border text-popover-foreground sm:max-w-2xl" showCloseButton={!busy} dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-foreground">
            <CalendarDays className="w-5 h-5 text-info" />
            ترحيل الرواتب الشهرية للدفتر
          </DialogTitle>
        </DialogHeader>

        {!dualWriteEnabled && (
          <div className="p-3 rounded-lg border border-warning/30 bg-warning-soft text-warning text-sm">
            يتطلب تفعيل <code className="text-warning">EMP_LEDGER_DUAL_WRITE_ENABLED=true</code>
          </div>
        )}

        <div className="flex items-start gap-2 p-3 rounded-lg border border-info/30 bg-info-soft text-info text-xs">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            هذا الترحيل لا ينشئ حركة خزنة. يتم تسجيل استحقاق الراتب فقط في دفتر الموظف. بالنسبة لموظفي VIP، اعرض المعاينة ثم رحّل استحقاق كل فرع من سياق الفرع نفسه؛ القيمة تعتمد على اتفاقية الفرع والشهر المختار.
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="salary-month" className="text-xs text-muted-foreground mb-1 block">الشهر</label>
            <Input
              id="salary-month"
              type="month"
              value={month}
              disabled={busy}
              onChange={(e) => { const next = e.target.value; changeSelection(() => { setMonth(next); setPostingDate(/^\d{4}-(0[1-9]|1[0-2])$/.test(next) ? lastDayOfMonth(next) : ""); }); }}
              className="min-h-11 bg-surface-muted border-border"
            />
          </div>
          <div>
            <label htmlFor="salary-posting-date" className="text-xs text-muted-foreground mb-1 block">تاريخ القيد</label>
            <Input
              id="salary-posting-date"
              type="date"
              value={postingDate}
              disabled={busy}
              onChange={(e) => changeSelection(() => setPostingDate(e.target.value))}
              className="min-h-11 bg-surface-muted border-border"
            />
          </div>
        </div>

        <div>
          <label className="text-xs text-muted-foreground mb-1 block">الموظفون</label>
          <Select disabled={busy} value={empScope} onValueChange={(v) => changeSelection(() => { setEmpScope(v as 'all' | 'one'); setEmpId(''); })}>
            <SelectTrigger aria-label="نطاق الموظفين" className="min-h-11 bg-surface-muted border-border">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="min-h-11 bg-surface-muted border-border">
              <SelectItem value="all">كل الموظفين الشهريين</SelectItem>
              <SelectItem value="one">موظف محدد</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {empScope === 'one' && (
          <Select disabled={busy || employeesLoading || !!employeesError} value={empId} onValueChange={(v) => changeSelection(() => setEmpId(v))}>
            <SelectTrigger aria-label="الموظف المحدد" className="min-h-11 bg-surface-muted border-border">
              <SelectValue placeholder="اختر موظفاً" />
            </SelectTrigger>
            <SelectContent className="bg-surface-muted border-border max-h-56">
              {monthlyEmployees.map((e) => (
                <SelectItem key={e.EmpID} value={String(e.EmpID)}>
                  {e.EmpName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {empScope === "one" && employeesLoading && <p role="status" className="text-xs text-muted-foreground">جاري تحميل الموظفين...</p>}
        {empScope === "one" && employeesError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive"><span>{employeesError}</span><Button type="button" variant="outline" disabled={busy} onClick={() => setEmployeeAttempt(v => v + 1)}>إعادة تحميل الموظفين</Button></div>}
        {error && (
          <div role="alert" className="p-3 rounded-lg border border-destructive/30 bg-destructive-soft text-destructive text-sm">
            {error}
          </div>
        )}

        {display && (
          <div className="space-y-2">
            <p className="font-semibold text-sm">{result ? "نتيجة الترحيل" : "معاينة قبل التنفيذ"} · {display.branchName || `فرع ${display.branchId}`}</p>
            <p className="text-xs text-muted-foreground">{display.month} · تاريخ القيد: {display.postingDate}</p>
            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
              <span>إجمالي الاستحقاقات المشمولة: {fmt(display.totalAmount)} ج.م</span>
              <span>· جديد: {display.counts.inserted}</span>
              <span>· تحديث: {display.counts.updated}</span>
              <span>· موجود: {display.counts.alreadyPosted}</span>
              <span>· أخطاء: {display.counts.errors}</span>
              <span>· مستثنى: {display.counts.skipped}</span>
            </div>
            {result && result.counts.errors > 0 && <p className="text-xs text-muted-foreground">الإجمالي يشمل الاستحقاقات محل المراجعة، وليس بالضرورة المبلغ المثبت بنجاح.</p>}
            {preview && preview.counts.errors === 0 && preview.counts.inserted + preview.counts.updated === 0 && <p role="status" className="text-sm text-muted-foreground">لا توجد قيود جديدة أو تحديثات مطلوبة لهذه المعاينة.</p>}
            <div className="rounded-lg border border-border overflow-hidden max-h-48 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-surface-muted text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-right">الموظف</th>
                    <th className="px-3 py-2 text-left">الراتب</th>
                    <th className="px-3 py-2 text-center">الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {display.rows.map((row) => (
                    <tr key={row.empId} className="border-t border-border">
                      <td className="px-3 py-2 text-foreground">{row.empName}</td>
                      <td className="px-3 py-2 text-left text-success">{fmt(row.amount)}</td>
                      <td className="px-3 py-2 text-center text-muted-foreground">{statusLabel(row.status)}{row.error && <p className="mt-1 text-xs text-destructive">{row.error}</p>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <DialogFooter className="gap-2 flex-row-reverse sm:flex-row-reverse" dir="rtl">
          <Button variant="outline" onClick={onClose} disabled={busy} className="min-h-11 border-border">
            إلغاء
          </Button>
          <Button
            variant="outline"
            onClick={handlePreview}
            disabled={!dualWriteEnabled || busy || !validSelection}
            className="min-h-11 border-info/40 text-info"
          >
            {loadingPreview ? <Loader2 className="w-4 h-4 animate-spin" /> : 'معاينة'}
          </Button>
          <Button
            onClick={handleApply}
            disabled={!dualWriteEnabled || !preview || busy || !validSelection || preview.counts.errors > 0 || preview.rows.some(row => row.status === "error") || preview.counts.inserted + preview.counts.updated === 0}
            className="min-h-11 bg-primary hover:bg-primary-hover text-primary-foreground"
          >
            {applying ? <Loader2 className="w-4 h-4 animate-spin" /> : 'تنفيذ الترحيل'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
