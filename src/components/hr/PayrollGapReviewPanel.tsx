'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle, AlertTriangle, Banknote, CalendarRange, CheckCircle2, ClipboardList,
  Loader2, Play, RefreshCw, UserCheck, Wrench,
} from 'lucide-react';
import KpiCard from '@/components/shared/KpiCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getCairoMonthCloseAwareMonth } from '@/lib/businessDate';
import type {
  PayrollGapApplyResponse,
  PayrollGapAssignAttendanceResponse,
  PayrollGapDayCategory,
  PayrollGapGenerateDayResponse,
  PayrollGapReviewResponse,
} from '@/lib/types/payroll-gap-review';
import { canAssignDayAttendance, canGenerateDayPayroll } from '@/lib/hr/employeePayrollGapReview.classify';
import { cn } from '@/lib/utils';

const fmt = (n: number) =>
  new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

const AR_MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

const CATEGORY_TONE: Record<PayrollGapDayCategory, string> = {
  ok: 'bg-success-soft text-success border-success/30',
  future: 'bg-muted text-muted-foreground border-border',
  schedule_off: 'bg-info-soft text-info border-info/30',
  schedule_off_with_payroll: 'bg-destructive-soft text-destructive border-destructive/30',
  missing_payroll: 'bg-warning-soft text-warning border-warning/30',
  incomplete_attendance: 'bg-warning-soft text-warning border-warning/30',
  attendance_no_payroll: 'bg-warning-soft text-warning border-warning/30',
  no_attendance: 'bg-muted text-muted-foreground border-border',
  non_payable_no_payroll: 'bg-brand-soft text-brand border-brand/30',
  posted_payroll: 'bg-info-soft text-info border-info/30',
};

interface EmployeeOption {
  EmpID: number;
  EmpName: string;
}

interface BranchOption {
  branchId: number;
  branchCode: string;
  branchName: string;
}

function parseMonth(monthStr: string): { year: number; month: number } {
  const [y, m] = monthStr.split('-').map(Number);
  return { year: y, month: m };
}

function matchesReview(data: unknown, empId: string, branchId: string, year: number, month: number): data is PayrollGapReviewResponse {
  if (!data || typeof data !== 'object') return false;
  const review = data as Partial<PayrollGapReviewResponse>;
  return review.empId === Number(empId) && review.branchId === Number(branchId) &&
    review.year === year && review.month === month && typeof review.empName === 'string' &&
    typeof review.branchName === 'string' && typeof review.reviewThroughDate === 'string' &&
    !!review.summary && [review.summary.payrollDays, review.summary.attendanceDays,
      review.summary.missingPayroll, review.summary.actionableDays].every(
      count => typeof count === 'number' && Number.isFinite(count),
    ) && Array.isArray(review.days) && review.days.every(row => row &&
      typeof row.workDate === 'string' && row.workDate.startsWith(`${year}-${String(month).padStart(2, '0')}-`) &&
      typeof row.actionable === 'boolean' && typeof row.category === 'string' &&
      Object.prototype.hasOwnProperty.call(CATEGORY_TONE, row.category));
}

const fieldClass = 'min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

export default function PayrollGapReviewPanel() {
  const defaultMonth = getCairoMonthCloseAwareMonth();
  const { year: initYear, month: initMonth } = parseMonth(defaultMonth);

  const [year, setYear] = useState(initYear);
  const [month, setMonth] = useState(initMonth);
  const [empId, setEmpId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [loadedReview, setReview] = useState<PayrollGapReviewResponse | null>(null);
  const review = matchesReview(loadedReview, empId, branchId, year, month) ? loadedReview : null;
  const [applyResult, setApplyResult] = useState<PayrollGapApplyResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [generatingDay, setGeneratingDay] = useState<string | null>(null);
  const [assigningDay, setAssigningDay] = useState<string | null>(null);
  const [rowFlash, setRowFlash] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [error, setError] = useState('');
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState('');
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  const [actionableOnly, setActionableOnly] = useState(false);
  const requestLock = useRef(false);
  const readController = useRef<AbortController | null>(null);
  const busy = loading || applying || generatingDay !== null || assigningDay !== null;

  const changeSelection = (update: () => void) => {
    if (requestLock.current) return;
    setReview(null);
    setApplyResult(null);
    setRowFlash({});
    setError('');
    setActionableOnly(false);
    update();
  };

  const [markScheduledOffAsDayOff, setMarkScheduledOffAsDayOff] = useState(true);
  const [removeScheduledOffPayroll, setRemoveScheduledOffPayroll] = useState(true);
  const [completeAttendance, setCompleteAttendance] = useState(true);
  const [generatePayroll, setGeneratePayroll] = useState(true);
  const [defaultCheckout, setDefaultCheckout] = useState('02:00');

  useEffect(() => {
    const controller = new AbortController();
    setOptionsLoading(true);
    setOptionsError('');
    (async () => {
      try {
        const [empRes, activeRes, branchesRes] = await Promise.all([
          fetch('/api/employees', { signal: controller.signal, cache: 'no-store' }),
          fetch('/api/branches/active', { signal: controller.signal, cache: 'no-store' }),
          fetch('/api/branches/available', { signal: controller.signal, cache: 'no-store' }),
        ]);
        if (controller.signal.aborted) return;
        if (!empRes.ok || !branchesRes.ok) throw new Error('تعذر تحميل الموظفين أو الفروع');
        if (empRes.ok) {
          const data = await empRes.json();
          const list = (Array.isArray(data) ? data : data.employees ?? []) as EmployeeOption[];
          if (!controller.signal.aborted) setEmployees(list.filter((e) => e.EmpID && e.EmpName));
        }
        const activeData = await activeRes.json().catch(() => ({}));
        const branchesData = await branchesRes.json().catch(() => ({}));
        const activeId =
          Number(
            activeData?.activeBranch?.BranchID ??
              activeData?.activeBranch?.branchId ??
              0,
          ) || null;
        const list = Array.isArray(branchesData?.branches)
          ? (branchesData.branches as Array<{
              BranchID: number;
              BranchCode: string;
              BranchName: string;
            }>).map((b) => ({
              branchId: Number(b.BranchID),
              branchCode: String(b.BranchCode ?? ''),
              branchName: String(b.BranchName ?? ''),
            }))
          : [];
        if (controller.signal.aborted) return;
        setBranches(list);
        setBranchId(previous => previous || (activeId ? String(activeId) : list[0] ? String(list[0].branchId) : ''));
      } catch {
        if (!controller.signal.aborted) setOptionsError('تعذر تحميل اختيارات الموظف والفرع. أعد المحاولة.');
      } finally {
        if (!controller.signal.aborted) setOptionsLoading(false);
      }
    })();
    return () => controller.abort();
  }, [optionsAttempt]);

  useEffect(() => () => readController.current?.abort(), []);

  const loadReview = useCallback(async () => {
    if (requestLock.current) return;
    if (!empId || !branchId) {
      setError('اختر الموظف والفرع أولاً');
      return;
    }
    requestLock.current = true;
    const controller = new AbortController();
    readController.current = controller;
    setLoading(true);
    setReview(null);
    setError('');
    setApplyResult(null);
    setRowFlash({});
    try {
      const qs = new URLSearchParams({
        empId,
        branchId,
        year: String(year),
        month: String(month),
      });
      const res = await fetch(`/api/admin/hr/payroll-gap-review?${qs}`, { signal: controller.signal, cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل تحميل المراجعة');
      if (!matchesReview(data, empId, branchId, year, month)) throw new Error('نتيجة التحليل لا تطابق الموظف والفرع والفترة المحددة.');
      if (!controller.signal.aborted) setReview(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'خطأ غير معروف');
    } finally {
      if (readController.current === controller) {
        readController.current = null;
        requestLock.current = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, [empId, branchId, year, month]);

  const runApply = useCallback(async () => {
    if (requestLock.current || !review || !review.days.some(row => row.actionable)) return;
    if (!(markScheduledOffAsDayOff || removeScheduledOffPayroll || completeAttendance || generatePayroll)) return;
    if (!window.confirm(`تنفيذ التصحيحات للموظف ${review.empName} في ${review.branchName} خلال ${AR_MONTHS[month - 1]} ${year}؟\nقد تشمل الخيارات المحددة حذف يوميات غير مرحّلة، وإعادة فتح أيام مغلقة ثم إغلاقها. راجع الاختيارات قبل التأكيد.`)) return;
    requestLock.current = true;
    setApplyResult(null);
    setRowFlash({});
    setApplying(true);
    setError('');
    try {
      const res = await fetch('/api/admin/hr/payroll-gap-review/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          empId: Number(empId),
          branchId: Number(branchId),
          year,
          month,
          options: {
            markScheduledOffAsDayOff,
            removeScheduledOffPayroll,
            completeIncompleteAttendance: completeAttendance,
            generateMissingPayroll: generatePayroll,
            skipFutureDays: true,
            reopenClosedDays: true,
            defaultCheckoutTime: defaultCheckout,
            notesPrefix: '[GapReview] ',
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل التنفيذ');
      const result = data as PayrollGapApplyResponse;
      if (!matchesReview(result.review, empId, branchId, year, month) ||
        result.empId !== Number(empId) || result.branchId !== Number(branchId) ||
        result.year !== year || result.month !== month || !Array.isArray(result.summary?.failures)) {
        throw new Error('تعذر التحقق من نتيجة التصحيح.');
      }
      setApplyResult(result);
      setReview(result.review);
    } catch (e) {
      setReview(null);
      setError((e instanceof Error ? e.message : 'خطأ غير معروف') + ' — أعد تحليل الشهر قبل أي تصحيح آخر.');
    } finally {
      requestLock.current = false;
      setApplying(false);
    }
  }, [
    empId, branchId, year, month, review,
    markScheduledOffAsDayOff, removeScheduledOffPayroll, completeAttendance, generatePayroll, defaultCheckout,
  ]);

  const generateDayPayroll = useCallback(
    async (workDate: string) => {
      if (requestLock.current || !review) return;
      const row = review.days.find(day => day.workDate === workDate);
      if (!row || !canGenerateDayPayroll(row, review.reviewThroughDate)) return;
      requestLock.current = true;
      setApplyResult(null);
      setGeneratingDay(workDate);
      setError('');
      try {
        const res = await fetch('/api/admin/hr/payroll-gap-review/generate-day', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            empId: Number(empId),
            branchId: Number(branchId),
            year,
            month,
            workDate,
            options: {
              defaultCheckoutTime: defaultCheckout,
              notesPrefix: '[GapReview] ',
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'فشل توليد اليومية');
        const result = data as PayrollGapGenerateDayResponse;
        if (result.workDate !== workDate || typeof result.success !== 'boolean' || !matchesReview(result.review, empId, branchId, year, month)) throw new Error('تعذر التحقق من نتيجة تصحيح اليوم.');
        setReview(result.review);
        setRowFlash((prev) => ({
          ...prev,
          [workDate]: { ok: result.success, message: result.message },
        }));
        if (!result.success) {
          setError(result.message);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'خطأ غير معروف';
        setReview(null);
        setError(msg + ' — أعد تحليل الشهر قبل أي تصحيح آخر.');
      } finally {
        requestLock.current = false;
        setGeneratingDay(null);
      }
    },
    [empId, branchId, year, month, review, defaultCheckout],
  );

  const assignDayAttendance = useCallback(
    async (workDate: string) => {
      if (requestLock.current || !review) return;
      const row = review.days.find(day => day.workDate === workDate);
      if (!row || !canAssignDayAttendance(row, review.reviewThroughDate)) return;
      requestLock.current = true;
      setApplyResult(null);
      setAssigningDay(workDate);
      setError('');
      try {
        const res = await fetch('/api/admin/hr/payroll-gap-review/assign-attendance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            empId: Number(empId),
            branchId: Number(branchId),
            year,
            month,
            workDate,
            options: {
              defaultCheckoutTime: defaultCheckout,
              notesPrefix: '[GapReview] ',
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'فشل تعيين الحضور');
        const result = data as PayrollGapAssignAttendanceResponse;
        if (result.workDate !== workDate || typeof result.success !== 'boolean' || !matchesReview(result.review, empId, branchId, year, month)) throw new Error('تعذر التحقق من نتيجة تصحيح اليوم.');
        setReview(result.review);
        setRowFlash((prev) => ({
          ...prev,
          [workDate]: { ok: result.success, message: result.message },
        }));
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'خطأ غير معروف';
        setReview(null);
        setError(msg + ' — أعد تحليل الشهر قبل أي تصحيح آخر.');
      } finally {
        requestLock.current = false;
        setAssigningDay(null);
      }
    },
    [empId, branchId, year, month, review, defaultCheckout],
  );

  const actionableRows = useMemo(
    () => review?.days.filter((d) => d.actionable) ?? [],
    [review],
  );

  const visibleRows = actionableOnly ? actionableRows : review?.days ?? [];
  const canApply = markScheduledOffAsDayOff || removeScheduledOffPayroll || completeAttendance || generatePayroll;

  const years = useMemo(() => {
    const y = new Date().getFullYear();
    return [y - 1, y, y + 1];
  }, []);

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-border bg-card p-4 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <ClipboardList className="w-6 h-6 text-primary shrink-0 mt-0.5" />
          <div>
            <h2 className="text-lg font-bold text-foreground">مراجعة فجوات اليوميات</h2>
            <p className="text-sm text-muted-foreground mt-1">
              تحليل شهري لموظف في فرع: أيام بدون يوميات، حضور ناقص، أيام إجازته من الجدول الأسبوعي، والأيام المستقبلية.
              التنفيذ التلقائي يطبّق نفس منطق التصحيح اليدوي (إجازة حسب الجدول، إكمال خروج، توليد يوميات).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="gap-employee" className="mb-1 block text-xs text-muted-foreground">الموظف</label>
            <select id="gap-employee" value={empId} disabled={busy || optionsLoading || !!optionsError} className={fieldClass} onChange={e => changeSelection(() => setEmpId(e.target.value))}>
              <option value="">اختر موظفاً</option>
              {employees.map(e => <option key={e.EmpID} value={String(e.EmpID)}>{e.EmpName}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="gap-branch" className="mb-1 block text-xs text-muted-foreground">الفرع</label>
            <select id="gap-branch" value={branchId} disabled={busy || optionsLoading || !!optionsError} className={fieldClass} onChange={e => changeSelection(() => setBranchId(e.target.value))}>
              <option value="">اختر فرعاً</option>
              {branchId && !branches.some(b => String(b.branchId) === branchId) && <option value={branchId}>الفرع {branchId}</option>}
              {branches.map(b => <option key={b.branchId} value={String(b.branchId)}>{b.branchName || b.branchCode}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="gap-year" className="mb-1 block text-xs text-muted-foreground">السنة</label>
            <select id="gap-year" value={String(year)} disabled={busy} className={fieldClass} onChange={e => changeSelection(() => setYear(Number(e.target.value)))}>
              {years.map(y => <option key={y} value={String(y)}>{y}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="gap-month" className="mb-1 block text-xs text-muted-foreground">الشهر</label>
            <select id="gap-month" value={String(month)} disabled={busy} className={fieldClass} onChange={e => changeSelection(() => setMonth(Number(e.target.value)))}>
              {AR_MONTHS.map((label, idx) => <option key={idx + 1} value={String(idx + 1)}>{label}</option>)}
            </select>
          </div>
        </div>
        {optionsLoading && <p role="status" className="text-sm text-muted-foreground">جاري تحميل الموظفين والفروع...</p>}
        {optionsError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive"><span>{optionsError}</span><Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setOptionsAttempt(v => v + 1)}>إعادة تحميل الاختيارات</Button></div>}

        <div className="flex flex-wrap gap-2">
          <Button type="button" className="min-h-11" onClick={loadReview} disabled={busy || optionsLoading || !!optionsError || !empId || !branchId}>
            {loading ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : <RefreshCw className="w-4 h-4 ml-2" />}
            تحليل الشهر
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive-soft px-4 py-3 text-destructive text-sm">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {busy && <p role="status" aria-busy="true" className="rounded-lg border border-border bg-card p-3 text-sm text-muted-foreground">{loading ? 'جاري تحليل الشهر...' : 'جاري تنفيذ التصحيح؛ لا تغيّر الاختيار حتى يكتمل.'}</p>}
      {!review && !busy && !error && <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">اختر الموظف والفرع والفترة، ثم اضغط تحليل الشهر قبل تنفيذ أي تصحيح.</p>}
      {review && (
        <>
          <p className="break-words text-sm font-semibold text-foreground">التحليل الحالي: {review.empName} · {review.branchName} · {AR_MONTHS[review.month - 1]} {review.year}</p>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiCard title="يوميات متولّدة" value={String(review.summary.payrollDays)} icon={<Banknote className="w-5 h-5" />} />
            <KpiCard title="حضور مسجّل" value={String(review.summary.attendanceDays)} icon={<CalendarRange className="w-5 h-5" />} />
            <KpiCard
              title="ناقص يوميات"
              value={String(review.summary.missingPayroll)}
              icon={<AlertTriangle className="w-5 h-5" />}
              variant={review.summary.missingPayroll > 0 ? 'warning' : 'default'}
            />
            <KpiCard title="يحتاج إجراء" value={String(review.summary.actionableDays)} icon={<Wrench className="w-5 h-5" />} />
          </div>

          <p className="text-xs text-muted-foreground">
            مراجعة حتى: <span className="text-foreground font-mono">{review.reviewThroughDate}</span>
            {' · '}
            الأيام بعد هذا التاريخ تُعرض كـ «مستقبلية» ولا تُولَّد تلقائياً.
            {review.employeeOffDaysLabel && (
              <>
                {' · '}
                أيام إجازة الموظف: <span className="text-info">{review.employeeOffDaysLabel}</span>
              </>
            )}
          </p>

          {actionableRows.length > 0 && (
            <div className="rounded-xl border border-warning/25 bg-warning-soft p-4 space-y-4">
              <h3 className="text-sm font-semibold text-warning flex items-center gap-2">
                <Wrench className="w-4 h-4" />
                إجراءات تلقائية ({actionableRows.length} يوم)
              </h3>
              <div className="grid sm:grid-cols-2 gap-2 text-sm text-foreground">
                <label className="flex min-h-11 items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={markScheduledOffAsDayOff}
                    onChange={(e) => setMarkScheduledOffAsDayOff(e.target.checked)}
                  />
                  يوم إجازته ({review.employeeOffDaysLabel || 'من الجدول'}) → إجازة
                </label>
                <label className="flex min-h-11 items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={removeScheduledOffPayroll}
                    onChange={(e) => setRemoveScheduledOffPayroll(e.target.checked)}
                  />
                  حذف يوميات أيام الإجازة (غير المرحّلة)
                </label>
                <label className="flex min-h-11 items-center gap-2 cursor-pointer">
                  <input type="checkbox" disabled={busy} checked={completeAttendance} onChange={(e) => setCompleteAttendance(e.target.checked)} />
                  إكمال حضور ناقص (خروج افتراضي)
                </label>
                <label className="flex min-h-11 items-center gap-2 cursor-pointer">
                  <input type="checkbox" disabled={busy} checked={generatePayroll} onChange={(e) => setGeneratePayroll(e.target.checked)} />
                  توليد اليوميات الناقصة
                </label>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="text-xs text-muted-foreground mb-1 block">وقت خروج افتراضي (ليلي)</label>
                  <Input
                    aria-label="وقت خروج افتراضي"
                    disabled={busy}
                    value={defaultCheckout}
                    onChange={(e) => setDefaultCheckout(e.target.value)}
                    className="w-28 font-mono"
                    placeholder="02:00"
                  />
                </div>
                <Button type="button" className="min-h-11" onClick={runApply} disabled={busy || !canApply} variant="default">
                  {applying ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : <Play className="w-4 h-4 ml-2" />}
                  تنفيذ التصحيحات
                </Button>
              </div>
            </div>
          )}

          {applyResult && (
            <div role="status" className={cn("rounded-xl border p-4 text-sm space-y-1", applyResult.summary.failures.length > 0 ? "border-warning/25 bg-warning-soft text-foreground" : "border-success/25 bg-success-soft text-success")}>
              <p className="font-semibold flex items-center gap-2">
                {applyResult.summary.failures.length > 0 ? <AlertTriangle className="w-4 h-4 text-warning" /> : <CheckCircle2 className="w-4 h-4" />}
                {applyResult.summary.failures.length > 0 ? "اكتمل التنفيذ مع أخطاء تحتاج مراجعة" : "تم التنفيذ"}
              </p>
              <p>
                إجازة مجدولة: {applyResult.summary.scheduledOffMarked}
                {' · '}
                حذف يوميات إجازة: {applyResult.summary.scheduledOffPayrollRemoved}
              </p>
              <p>إكمال حضور: {applyResult.summary.attendanceCompleted} · توليد يوميات: {applyResult.summary.payrollGenerated}</p>
              {applyResult.summary.failures.length > 0 && (
                <p className="text-destructive">أخطاء: {applyResult.summary.failures.join(' · ')}</p>
              )}
            </div>
          )}

          <div className="rounded-xl border border-border overflow-hidden">
            <div className="px-4 py-3 border-b border-border bg-card flex flex-wrap items-center justify-between gap-2">
              <h3 className="min-w-0 break-words text-sm font-semibold text-foreground">تفاصيل الأيام · {visibleRows.length}</h3>
              <Button type="button" variant="outline" className="min-h-11" aria-pressed={actionableOnly} onClick={() => setActionableOnly(v => !v)}>{actionableOnly ? "عرض كل الأيام" : "عرض ما يحتاج إجراء"}</Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[900px]">
                <thead>
                  <tr className="border-b border-border text-muted-foreground text-xs">
                    <th className="px-3 py-3 text-right">التاريخ</th>
                    <th className="px-3 py-3 text-right">اليوم</th>
                    <th className="px-3 py-3 text-right">الحالة</th>
                    <th className="px-3 py-3 text-right">حضور</th>
                    <th className="px-3 py-3 text-right">دخول</th>
                    <th className="px-3 py-3 text-right">خروج</th>
                    <th className="px-3 py-3 text-right">يومية</th>
                    <th className="px-3 py-3 text-right">ساعات</th>
                    <th className="px-3 py-3 text-right">إجراء مقترح</th>
                    <th className="px-3 py-3 text-right">رابط</th>
                    <th className="px-3 py-3 text-right">إجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.length === 0 && <tr><td colSpan={11} className="p-4 text-center text-muted-foreground">لا توجد أيام مطابقة للعرض الحالي.</td></tr>}
                  {visibleRows.map((row) => (
                    <tr
                      key={row.workDate}
                      className={cn(
                        'border-b border-border',
                        row.actionable && 'bg-warning-soft',
                      )}
                    >
                      <td className="px-3 py-2.5 font-mono text-foreground">{row.workDate}</td>
                      <td className="px-3 py-2.5 text-muted-foreground">
                        {row.dayNameAr}
                        {row.isScheduledOff && (
                          <span className="mr-1.5 inline-flex rounded border border-info/30 bg-info-soft px-1.5 py-0.5 text-[10px] text-info">
                            إجازة
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={cn('inline-flex rounded-md border px-2 py-0.5 text-xs', CATEGORY_TONE[row.category])}>
                          {row.categoryLabelAr}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground">{row.attendanceStatus ?? '—'}</td>
                      <td className="px-3 py-2.5 font-mono">{row.checkIn ?? '—'}</td>
                      <td className="px-3 py-2.5 font-mono">{row.checkOut ?? '—'}</td>
                      <td className="px-3 py-2.5 font-mono text-success">
                        {row.dailyWage != null ? fmt(row.dailyWage) : '—'}
                      </td>
                      <td className="px-3 py-2.5 font-mono">{row.actualHours ?? '—'}</td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">{row.suggestedActionAr ?? '—'}</td>
                      <td className="px-3 py-2.5">
                        <Link
                          href={`/admin/hr?tab=daily-payroll&branchId=${review.branchId}&workDate=${row.workDate}`}
                          className="text-xs text-primary hover:underline"
                        >
                          يوميات
                        </Link>
                      </td>
                      <td className="px-3 py-2.5">
                        {(() => {
                          const canAssign = canAssignDayAttendance(row, review.reviewThroughDate);
                          const canGenerate = canGenerateDayPayroll(row, review.reviewThroughDate);
                          const rowBusy =
                            assigningDay === row.workDate || generatingDay === row.workDate;

                          if (!canAssign && !canGenerate && !rowFlash[row.workDate]) {
                            return <span className="text-xs text-muted-foreground">—</span>;
                          }

                          return (
                            <div className="flex flex-col items-start gap-1">
                              {canAssign && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="min-h-11 text-xs whitespace-nowrap"
                                  disabled={busy || rowBusy}
                                  onClick={() => assignDayAttendance(row.workDate)}
                                >
                                  {assigningDay === row.workDate ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin ml-1" />
                                  ) : (
                                    <UserCheck className="w-3.5 h-3.5 ml-1" />
                                  )}
                                  تعيين الحضور
                                </Button>
                              )}
                              {canGenerate && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="min-h-11 text-xs whitespace-nowrap"
                                  disabled={busy || rowBusy}
                                  onClick={() => generateDayPayroll(row.workDate)}
                                >
                                  {generatingDay === row.workDate ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin ml-1" />
                                  ) : (
                                    <Banknote className="w-3.5 h-3.5 ml-1" />
                                  )}
                                  توليد يومية
                                </Button>
                              )}
                              {rowFlash[row.workDate] && (
                                <span
                                  className={cn(
                                    'text-[10px] max-w-[140px] leading-tight',
                                    rowFlash[row.workDate].ok ? 'text-success' : 'text-destructive',
                                  )}
                                >
                                  {rowFlash[row.workDate].message}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
