'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  Banknote,
  Calendar,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  LayoutList,
  Loader2,
  MinusCircle,
  RefreshCw,
  Target,
  User,
  Wallet,
} from 'lucide-react';
import KpiCard from '@/components/shared/KpiCard';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import SmartAttendanceFixDialog from '@/components/hr/SmartAttendanceFixDialog';
import {
  EMPLOYMENT_TYPE_LABELS,
  PAYROLL_METHOD_LABELS,
} from '@/lib/hr/employee-hr-model';
import type {
  EmployeeMonthlyPayrollReport,
} from '@/lib/reports/employee-monthly-payroll.types';
import type { EmployeeMonthlyQuickReviewRow } from '@/lib/reports/employeeMonthlyQuickReview.types';
import {
  canEditAttendanceForWage,
  needsAttendanceWageReview,
} from '@/lib/reports/employeeMonthlyAttendanceFix';
import {
  formatCurrencyAr,
  formatDurationAr,
  formatScheduleRangeAr,
  formatTime12hAr,
} from '@/lib/reports/reportFormatters';
import { shortBranchName } from '@/lib/hr/dailyPayrollClosingUi';
import { hrBranchPalette, parseHrBranchOptions, type HrBranchOption } from '@/lib/hr/hrBranchUi';

interface EmployeeOption {
  EmpID: number;
  EmpName: string;
  Job?: string | null;
  isActive?: boolean | number;
}

function getCairoNowParts(): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(new Date());
  return {
    year: Number(parts.find((p) => p.type === 'year')?.value),
    month: Number(parts.find((p) => p.type === 'month')?.value),
  };
}

const MONTHS = [
  { value: 1, label: 'يناير' },
  { value: 2, label: 'فبراير' },
  { value: 3, label: 'مارس' },
  { value: 4, label: 'أبريل' },
  { value: 5, label: 'مايو' },
  { value: 6, label: 'يونيو' },
  { value: 7, label: 'يوليو' },
  { value: 8, label: 'أغسطس' },
  { value: 9, label: 'سبتمبر' },
  { value: 10, label: 'أكتوبر' },
  { value: 11, label: 'نوفمبر' },
  { value: 12, label: 'ديسمبر' },
];

const BADGE_CLASSES: Record<string, string> = {
  success: 'bg-success-soft text-success border-success/30',
  warning: 'bg-warning-soft text-warning border-warning/30',
  danger: 'bg-destructive-soft text-destructive border-destructive/30',
  muted: 'bg-muted text-muted-foreground border-border',
  info: 'bg-info-soft text-info border-info/30',
  neutral: 'bg-muted text-foreground border-border',
};

function StatusBadge({ label, variant }: { label: string; variant: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${BADGE_CLASSES[variant] ?? BADGE_CLASSES.neutral}`}
    >
      {label}
    </span>
  );
}

function hoursLabel(hours: number | null | undefined): string {
  if (hours == null) return '—';
  const mins = Math.round(hours * 60);
  return formatDurationAr(mins);
}

function moneyOrDash(value: number | null | undefined): string {
  if (value == null) return '—';
  return formatCurrencyAr(value);
}

function dayBranchBadge(
  day: {
    attendanceBranchCode: string | null;
    attendanceBranchName: string | null;
  },
  branchCodes: readonly string[],
) {
  if (!day.attendanceBranchCode && !day.attendanceBranchName) return null;
  const code = String(day.attendanceBranchCode ?? '');
  const label = shortBranchName({
    branchCode: code || '—',
    branchName: day.attendanceBranchName || code || '—',
  });
  const tone = hrBranchPalette(code, branchCodes).badge;
  return (
    <span
      className={`inline-flex items-center mt-1 px-1.5 py-0.5 rounded text-[10px] font-medium border ${tone}`}
      title={`اليومية من فرع ${label}`}
    >
      {label}
    </span>
  );
}

export default function EmployeeMonthlyReportPanel() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const cairoNow = getCairoNowParts();

  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [employeeId, setEmployeeId] = useState(searchParams.get('employeeId') ?? '');
  const [year, setYear] = useState(Number(searchParams.get('year')) || cairoNow.year);
  const [month, setMonth] = useState(Number(searchParams.get('month')) || cairoNow.month);
  const [report, setReport] = useState<EmployeeMonthlyPayrollReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [employeesLoading, setEmployeesLoading] = useState(true);
  const [onlyWorkDays, setOnlyWorkDays] = useState(false);
  const [sessionBranchId, setSessionBranchId] = useState<number | null>(null);
  const [branchOptions, setBranchOptions] = useState<HrBranchOption[]>([]);
  const branchCodes = useMemo(() => branchOptions.map((o) => o.code), [branchOptions]);
  const [attendanceFix, setAttendanceFix] = useState<{
    workDate: string;
    branchId: number;
  } | null>(null);
  const [fixBusy, setFixBusy] = useState(false);
  const [fixMsg, setFixMsg] = useState('');

  const [quickLoading, setQuickLoading] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quickAsOfDate, setQuickAsOfDate] = useState<string | null>(null);
  const [quickRows, setQuickRows] = useState<EmployeeMonthlyQuickReviewRow[] | null>(null);

  const yearOptions = useMemo(() => {
    const current = cairoNow.year;
    return Array.from({ length: 8 }, (_, i) => current - 5 + i);
  }, [cairoNow.year]);

  const syncUrl = useCallback(
    (empId: string, y: number, m: number) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set('tab', 'monthly-report');
      if (empId) params.set('employeeId', empId);
      else params.delete('employeeId');
      params.set('year', String(y));
      params.set('month', String(m));
      router.replace(`/admin/hr?${params.toString()}`, { scroll: false });
    },
    [router, searchParams],
  );

  const fetchReport = useCallback(async (empId: string, y: number, m: number) => {
    if (!empId) {
      setReport(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        employeeId: empId,
        year: String(y),
        month: String(m),
      });
      const res = await fetch(`/api/admin/hr/employee-monthly-report?${params}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل تحميل التقرير');
      setReport(data);
      setBranchOptions(parseHrBranchOptions(data.branchOptions));
      if (data.branch?.branchId) setSessionBranchId(Number(data.branch.branchId));
    } catch (err) {
      setReport(null);
      setError(err instanceof Error ? err.message : 'خطأ غير معروف');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchQuickReview = useCallback(async (y: number, m: number) => {
    setQuickLoading(true);
    setQuickError(null);
    try {
      const params = new URLSearchParams({
        year: String(y),
        month: String(m),
        employeeScope: 'all',
      });
      const res = await fetch(`/api/admin/hr/employee-monthly-quick-review?${params}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل تحميل المراجعة السريعة');
      setQuickAsOfDate(data.asOfDate ?? data.workDate ?? null);
      setQuickRows(Array.isArray(data.rows) ? data.rows : []);
    } catch (err) {
      setQuickRows(null);
      setQuickAsOfDate(null);
      setQuickError(err instanceof Error ? err.message : 'خطأ غير معروف');
    } finally {
      setQuickLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      setEmployeesLoading(true);
      try {
        const res = await fetch('/api/employees');
        const active: EmployeeOption[] = res.ok ? await res.json() : [];
        setEmployees(
          active
            .filter((e) => e.isActive === true || e.isActive === 1 || e.isActive == null)
            .sort((a, b) => a.EmpName.localeCompare(b.EmpName, 'ar')),
        );
      } catch {
        setEmployees([]);
      } finally {
        setEmployeesLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    const urlEmp = searchParams.get('employeeId');
    const urlYear = Number(searchParams.get('year')) || cairoNow.year;
    const urlMonth = Number(searchParams.get('month')) || cairoNow.month;
    if (urlEmp) setEmployeeId(urlEmp);
    setYear(urlYear);
    setMonth(urlMonth);
    if (urlEmp) fetchReport(urlEmp, urlYear, urlMonth);
  }, [searchParams, fetchReport, cairoNow.year, cairoNow.month]);


  const ensureSessionBranch = useCallback(async (branchId: number) => {
    if (sessionBranchId === branchId) return true;
    try {
      const res = await fetch('/api/auth/switch-branch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchId }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.message || data.error || 'تعذر تبديل الفرع');
      }
      setSessionBranchId(branchId);
      return true;
    } catch {
      return false;
    }
  }, [sessionBranchId]);

  const refreshAfterAttendanceFix = useCallback(async (workDate: string, branchId: number) => {
    if (!employeeId) return;
    setFixBusy(true);
    setFixMsg('');
    try {
      const switched = await ensureSessionBranch(branchId);
      if (!switched) {
        setFixMsg('تم حفظ الحضور — تعذر تبديل الفرع لإعادة احتساب اليومية');
        await fetchReport(employeeId, year, month);
        setFixBusy(false);
        setTimeout(() => setFixMsg(''), 6000);
        return;
      }
      // Re-generate daily wage from updated hours so the report stays up to date.
      const genRes = await fetch('/api/payroll/daily/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workDate,
          empIds: [Number(employeeId)],
        }),
      });
      const genData = await genRes.json().catch(() => ({}));
      if (!genRes.ok) {
        setFixMsg(
          genData.error ||
            'تم حفظ الحضور — تعذر إعادة توليد اليومية تلقائيًا (اضغط عرض بعد التوليد)',
        );
      } else {
        setFixMsg('تم تحديث الحضور وإعادة احتساب أساسي اليوم');
      }
    } catch {
      setFixMsg('تم حفظ الحضور — حدّث التقرير بعد توليد اليومية');
    } finally {
      await fetchReport(employeeId, year, month);
      setFixBusy(false);
      setTimeout(() => setFixMsg(''), 6000);
    }
  }, [employeeId, year, month, fetchReport, ensureSessionBranch]);


  const handleApply = () => {
    syncUrl(employeeId, year, month);
    void fetchReport(employeeId, year, month);
  };

  const shiftMonth = (delta: number) => {
    let newMonth = month + delta;
    let newYear = year;
    if (newMonth < 1) {
      newMonth = 12;
      newYear -= 1;
    }
    if (newMonth > 12) {
      newMonth = 1;
      newYear += 1;
    }
    setYear(newYear);
    setMonth(newMonth);
    syncUrl(employeeId, newYear, newMonth);
    if (employeeId) fetchReport(employeeId, newYear, newMonth);
  };

  const visibleDays = useMemo(() => {
    if (!report) return [];
    if (!onlyWorkDays) return report.days;
    return report.days.filter(
      (d) =>
        d.isScheduledWorkDay ||
        d.checkIn ||
        (d.baseWage != null && d.baseWage > 0) ||
        (d.targetAmount != null && d.targetAmount > 0) ||
        d.deductions > 0 ||
        d.advances > 0,
    );
  }, [report, onlyWorkDays]);

  const methodLabel = report?.employee.payrollMethod
    ? PAYROLL_METHOD_LABELS[
        report.employee.payrollMethod as keyof typeof PAYROLL_METHOD_LABELS
      ] ?? report.employee.payrollMethod
    : null;

  const employmentLabel = report?.employee.employmentType
    ? EMPLOYMENT_TYPE_LABELS[
        report.employee.employmentType as keyof typeof EMPLOYMENT_TYPE_LABELS
      ] ?? report.employee.employmentType
    : null;

  return (
    <div className="space-y-5" dir="rtl">
      {/* Hero filter strip */}
      <div className="relative overflow-hidden rounded-2xl border border-brand/25 bg-card">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'radial-gradient(circle at 20% 20%, var(--brand-soft) 0, transparent 40%), radial-gradient(circle at 80% 80%, var(--primary-soft) 0, transparent 35%)',
          }}
        />
        <div className="relative p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-brand text-xs font-medium mb-1">
                <FileSpreadsheet className="h-3.5 w-3.5" />
                كشف شهري شامل
              </div>
              <h2 className="text-xl font-semibold text-foreground">تقرير الموظف الشهري</h2>
              <p className="text-sm text-muted-foreground mt-1 max-w-xl">
                حضور وانصراف · ساعات العمل · الأساسي اليومي · خصومات · تارجت — كل يوم في مكان واحد
              </p>
            </div>
            {report && (
              <div className="rounded-xl border border-border bg-background px-4 py-3 text-left sm:text-right">
                <div className="text-lg font-semibold text-foreground">{report.employee.name}</div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  {report.employee.job || '—'}
                  {employmentLabel ? ` · ${employmentLabel}` : ''}
                  {methodLabel ? ` · ${methodLabel}` : ''}
                </div>
                <div className="text-xs text-brand mt-1 flex items-center gap-1 justify-end">
                  <Calendar className="h-3 w-3" />
                  {report.period.monthLabelAr}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="space-y-1.5 lg:col-span-2">
              <label className="text-xs text-muted-foreground">الموظف</label>
              <Select
                value={employeeId || undefined}
                onValueChange={setEmployeeId}
                disabled={employeesLoading}
              >
                <SelectTrigger className="bg-background border-border">
                  <SelectValue
                    placeholder={employeesLoading ? 'جاري التحميل...' : 'اختر الموظف'}
                  />
                </SelectTrigger>
                <SelectContent>
                  {employees.map((e) => (
                    <SelectItem key={e.EmpID} value={String(e.EmpID)}>
                      {e.EmpName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-muted-foreground">الشهر</label>
              <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
                <SelectTrigger className="bg-background border-border">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MONTHS.map((m) => (
                    <SelectItem key={m.value} value={String(m.value)}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-muted-foreground">السنة</label>
              <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
                <SelectTrigger className="bg-background border-border">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {yearOptions.map((y) => (
                    <SelectItem key={y} value={String(y)}>
                      {y}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-end gap-2">
              <Button variant="outline" size="icon" onClick={() => shiftMonth(-1)} title="الشهر السابق">
                <ChevronRight className="h-4 w-4" />
              </Button>
              <Button variant="outline" size="icon" onClick={() => shiftMonth(1)} title="الشهر التالي">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                onClick={handleApply}
                disabled={!employeeId || loading}
                className="flex-1 bg-primary hover:bg-primary-hover text-primary-foreground"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4 ml-1" />
                )}
                عرض
              </Button>
            </div>
          </div>

        </div>
      </div>

      {/* Quick team review — month summary for all employees */}
      <section className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-foreground text-xs font-medium mb-1">
              <LayoutList className="h-3.5 w-3.5 text-brand" />
              مراجعة سريعة للفريق
            </div>
            <h3 className="text-base font-semibold text-foreground">كل أيام الشهر لكل الموظفين</h3>
            <p className="text-xs text-muted-foreground mt-1">
              صف لكل يوم: حضور · انصراف · الفرع · اليومية · التارجت حتى اليوم
            </p>
          </div>
          <Button
            type="button"
            onClick={() => void fetchQuickReview(year, month)}
            disabled={quickLoading}
            className="bg-primary hover:bg-primary-hover text-primary-foreground font-bold gap-2 shrink-0"
          >
            {quickLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <LayoutList className="h-4 w-4" />
            )}
            جلب أيام الشهر
          </Button>
        </div>

        {quickError && (
          <div className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive-soft px-3 py-2 text-destructive text-sm">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {quickError}
          </div>
        )}

        {quickRows && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              من أول الشهر حتى{' '}
              <span className="text-foreground tabular-nums">{quickAsOfDate ?? '—'}</span>
              {' · '}
              {quickRows.length} صف
              {' · '}
              {new Set(quickRows.map((r) => r.employeeId)).size} موظف
            </p>
            {quickRows.length === 0 ? (
              <p className="text-sm text-muted-foreground py-6 text-center">
                لا توجد بيانات حضور أو يومية أو تارجت في هذا الشهر
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border max-h-[70vh] overflow-y-auto">
                <table className="w-full text-sm min-w-[860px]">
                  <thead className="sticky top-0 z-10">
                    <tr className="border-b border-border bg-background text-muted-foreground">
                      <th className="text-right p-2.5 font-medium">الموظف</th>
                      <th className="text-right p-2.5 font-medium">اليوم</th>
                      <th className="text-right p-2.5 font-medium">حضور</th>
                      <th className="text-right p-2.5 font-medium">انصراف</th>
                      <th className="text-right p-2.5 font-medium">الفرع</th>
                      <th className="text-right p-2.5 font-medium">اليومية</th>
                      <th className="text-right p-2.5 font-medium">التارجت حتى اليوم</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quickRows.map((row, idx) => {
                      const prev = idx > 0 ? quickRows[idx - 1] : null;
                      const showName = !prev || prev.employeeId !== row.employeeId;
                      return (
                        <tr
                          key={`${row.employeeId}-${row.workDate}`}
                          className={`border-b border-border hover:bg-surface-muted ${
                            showName && idx > 0 ? 'border-t border-border' : ''
                          }`}
                        >
                          <td className="p-2.5 text-foreground font-medium whitespace-nowrap">
                            {showName ? (
                              <span className="inline-flex items-center gap-1.5">
                                {row.employeeName}
                                {!row.isActive && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-normal">
                                    موقوف
                                  </span>
                                )}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">·</span>
                            )}
                          </td>
                          <td className="p-2.5 tabular-nums text-foreground whitespace-nowrap">
                            {row.workDate}
                          </td>
                          <td className="p-2.5 tabular-nums text-foreground">
                            {formatTime12hAr(row.checkIn) ?? '—'}
                          </td>
                          <td className="p-2.5 tabular-nums text-foreground">
                            {formatTime12hAr(row.checkOut) ?? '—'}
                          </td>
                          <td className="p-2.5 text-foreground whitespace-nowrap">
                            {row.branchCode || row.branchName
                              ? shortBranchName({
                                  branchCode: row.branchCode || '—',
                                  branchName: row.branchName || row.branchCode || '—',
                                })
                              : '—'}
                          </td>
                          <td className="p-2.5 tabular-nums text-warning">
                            {row.dailyWage == null ? '—' : formatCurrencyAr(row.dailyWage)}
                          </td>
                          <td className="p-2.5 tabular-nums text-success">
                            {row.targetMtd == null ? '—' : formatCurrencyAr(row.targetMtd)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {!employeeId && !loading && (
        <div className="rounded-2xl border border-dashed border-border bg-card p-12 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-border bg-background">
            <User className="h-7 w-7 text-muted-foreground" />
          </div>
          <p className="text-foreground font-medium">اختر الموظف عشان يظهر كشف الشهر</p>
          <p className="text-sm text-muted-foreground mt-1">الحضور · الأساسي · الخصومات · التارجت اليومي</p>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive-soft p-4 flex items-start gap-3 text-destructive">
          <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
          <div>
            <p>{error}</p>
            {employeeId && (
              <Button variant="link" className="text-destructive p-0 h-auto mt-2" onClick={handleApply}>
                إعادة المحاولة
              </Button>
            )}
          </div>
        </div>
      )}

      {(fixMsg || fixBusy) && (
        <div className="rounded-xl border border-success/25 bg-success-soft px-4 py-3 flex items-center gap-2 text-sm text-success">
          {fixBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {fixBusy ? 'جاري تحديث الحضور والراتب...' : fixMsg}
        </div>
      )}

      {loading && employeeId && (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="h-7 w-7 animate-spin ml-3" />
          جاري تجهيز كشف الشهر...
        </div>
      )}

      {report && !loading && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
            <KpiCard
              title="صافي الشهر"
              value={formatCurrencyAr(report.summary.monthNet)}
              icon={<Wallet className="h-5 w-5" />}
              variant="primary"
            />
            <KpiCard
              title="إجمالي الأساسي"
              value={formatCurrencyAr(report.summary.totalBaseWage)}
              icon={<Banknote className="h-5 w-5" />}
            />
            {report.summary.monthlySalaryDue > 0 && (
              <KpiCard
                title="الراتب الشهري للفرع"
                value={formatCurrencyAr(report.summary.monthlySalaryDue)}
                icon={<Banknote className="h-5 w-5" />}
              />
            )}
            <KpiCard
              title="التارجت"
              value={formatCurrencyAr(report.summary.totalTargetAmount)}
              icon={<Target className="h-5 w-5" />}
            />
            <KpiCard
              title="الخصومات"
              value={formatCurrencyAr(report.summary.totalDeductions)}
              icon={<MinusCircle className="h-5 w-5" />}
              variant="warning"
            />
            <KpiCard
              title="ساعات العمل"
              value={hoursLabel(report.summary.totalActualHours)}
              icon={<Clock className="h-5 w-5" />}
            />
            <KpiCard
              title="أيام حضور / غياب"
              value={`${report.summary.attendanceDays} / ${report.summary.absentDays}`}
              icon={<Calendar className="h-5 w-5" />}
            />
          </div>

          {(report.summary.partialHourlyDays > 0 || report.summary.totalBaseShortfall > 0) && (
            <div className="rounded-xl border border-warning/25 bg-warning-soft px-4 py-3 flex flex-wrap items-center gap-3 text-sm">
              <span className="inline-flex items-center gap-1.5 text-warning font-medium">
                <Clock className="h-4 w-4" />
                أيام ساعات ناقصة: {report.summary.partialHourlyDays}
              </span>
              <span className="text-muted-foreground">|</span>
              <span className="text-warning">
                فرق الأساسي عن اليوم الكامل:{' '}
                <strong className="text-warning">
                  {formatCurrencyAr(report.summary.totalBaseShortfall)}
                </strong>
              </span>
              <span className="text-muted-foreground text-xs">
                (في نظام الساعة: اليوم الناقص بيتحسب بالمخدوم فعلًا)
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-sm">
            {[
              ['أيام مجدولة', String(report.summary.scheduledDays)],
              ['ساعات مجدولة', hoursLabel(report.summary.totalScheduledHours)],
              ['سلف الشهر', formatCurrencyAr(report.summary.totalAdvances)],
              ['مبيعات التارجت', formatCurrencyAr(report.summary.totalTargetSales)],
              ['انصراف ناقص', String(report.summary.incompleteAttendanceDays)],
              ['مرجع يوم كامل*', formatCurrencyAr(report.summary.totalFullDayBase)],
            ].map(([label, val]) => (
              <div key={label} className="rounded-lg border border-border bg-background px-3 py-2">
                <div className="text-muted-foreground text-xs">{label}</div>
                <div className="text-foreground font-medium">{val}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-foreground">تفصيل الأيام</h3>
            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={onlyWorkDays}
                onChange={(e) => setOnlyWorkDays(e.target.checked)}
                className="rounded border-border"
              />
              إخفاء أيام الراحة الفارغة
            </label>
          </div>

          <div className="rounded-xl border border-border overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1180px] text-sm">
                <thead className="sticky top-0 z-10 bg-card border-b border-border">
                  <tr className="text-muted-foreground text-xs">
                    <th className="px-3 py-3 text-right font-medium">اليوم</th>
                    <th className="px-3 py-3 text-right font-medium">الموعد</th>
                    <th className="px-3 py-3 text-right font-medium">حضور</th>
                    <th className="px-3 py-3 text-right font-medium">انصراف</th>
                    <th className="px-3 py-3 text-right font-medium">ساعات</th>
                    <th className="px-3 py-3 text-right font-medium">الحالة</th>
                    <th className="px-3 py-3 text-right font-medium">الأساسي</th>
                    <th className="px-3 py-3 text-right font-medium min-w-[200px]">ملاحظة الأساسي</th>
                    <th className="px-3 py-3 text-right font-medium">خصم</th>
                    <th className="px-3 py-3 text-right font-medium">تارجت</th>
                    <th className="px-3 py-3 text-right font-medium">صافي اليوم</th>
                    <th className="px-3 py-3 text-center font-medium">تصحيح</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleDays.map((day) => {
                    const rowClass = [
                      'border-b border-border transition-colors',
                      day.isDayOff && !day.checkIn ? 'bg-card opacity-75' : '',
                      day.isPartialDay ? 'bg-warning-soft' : '',
                      day.statusCode === 'absent' ? 'bg-destructive-soft' : '',
                      day.isFutureDate ? 'opacity-50' : '',
                    ]
                      .filter(Boolean)
                      .join(' ');

                    return (
                      <tr key={day.date} className={rowClass}>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="text-foreground font-medium">{day.dayNameAr}</div>
                          <div className="text-[11px] text-muted-foreground font-mono">{day.date}</div>
                          {dayBranchBadge(day, branchCodes)}
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap text-xs">
                          {day.scheduledStart && day.scheduledEnd
                            ? formatScheduleRangeAr(day.scheduledStart, day.scheduledEnd)
                            : '—'}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {formatTime12hAr(day.checkIn) ?? '—'}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {day.checkOutLabelAr ?? formatTime12hAr(day.checkOut) ?? '—'}
                          {day.breakMinutes > 0 && (
                            <div className="text-[10px] text-muted-foreground">
                              مستقطع {day.breakMinutes}د
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={day.isPartialDay ? 'text-warning font-medium' : 'text-foreground'}>
                            {hoursLabel(day.actualHours)}
                          </span>
                          {day.scheduledHours != null && day.actualHours != null && (
                            <div className="text-[10px] text-muted-foreground">
                              من {hoursLabel(day.scheduledHours)}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <StatusBadge label={day.statusLabelAr} variant={day.badgeVariant} />
                          {(day.lateMinutes > 0 || day.earlyLeaveMinutes > 0) && (
                            <div className="text-[10px] text-muted-foreground mt-1 space-x-1 space-x-reverse">
                              {day.lateMinutes > 0 && <span>تأخير {day.lateMinutes}د</span>}
                              {day.earlyLeaveMinutes > 0 && (
                                <span>انصراف مبكر {day.earlyLeaveMinutes}د</span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div
                            className={`font-semibold ${day.isPartialDay ? 'text-warning' : 'text-foreground'}`}
                          >
                            {moneyOrDash(day.baseWage)}
                          </div>
                          {day.isPartialDay && day.fullDayBase != null && (
                            <div className="text-[10px] text-muted-foreground line-through">
                              {formatCurrencyAr(day.fullDayBase)}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          {day.baseWageNoteAr ? (
                            <span
                              className={`text-xs leading-relaxed ${
                                day.isPartialDay
                                  ? 'text-warning'
                                  : 'text-muted-foreground'
                              }`}
                            >
                              {day.baseWageNoteAr}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {day.deductions > 0 ? (
                            <span className="text-destructive font-medium">
                              {formatCurrencyAr(day.deductions)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                          {day.advances > 0 && (
                            <div className="text-[10px] text-warning">
                              سلفة {formatCurrencyAr(day.advances)}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {day.targetAmount != null ? (
                            <>
                              <div className="text-success font-medium">
                                {formatCurrencyAr(day.targetAmount)}
                              </div>
                              {day.targetSales != null && (
                                <div className="text-[10px] text-muted-foreground">
                                  مبيعات {formatCurrencyAr(day.targetSales)}
                                </div>
                              )}
                            </>
                          ) : day.targetPersistence === 'not_generated' ? (
                            <span className="text-[11px] text-muted-foreground">لم يُولَّد</span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap font-semibold text-brand">
                          {day.isFutureDate ? '—' : formatCurrencyAr(day.dayNet)}
                        </td>
                        <td className="px-2 py-2.5 text-center">
                          {canEditAttendanceForWage(day) &&
                          (day.attendanceBranchId || report.branch?.branchId) ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={fixBusy}
                              title={
                                needsAttendanceWageReview(day)
                                  ? 'مراجعة الحضور — الأساسي يعتمد على الساعات'
                                  : 'تعديل الحضور والانصراف'
                              }
                              className={
                                needsAttendanceWageReview(day)
                                  ? 'h-8 text-[11px] gap-1 border-warning/40 bg-warning-soft text-warning hover:bg-warning-soft'
                                  : 'h-8 text-[11px] gap-1 border-border text-foreground'
                              }
                              data-testid={`monthly-fix-attendance-${day.date}`}
                              onClick={() =>
                                setAttendanceFix({
                                  workDate: day.date,
                                  branchId: Number(
                                    day.attendanceBranchId || report.branch.branchId,
                                  ),
                                })
                              }
                            >
                              <CalendarClock className="w-3.5 h-3.5" />
                              {needsAttendanceWageReview(day) ? 'راجع الحضور' : 'تعديل'}
                            </Button>
                          ) : (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-card border-t border-border">
                  <tr className="text-xs text-foreground">
                    <td className="px-3 py-3 font-semibold" colSpan={4}>
                      إجمالي الشهر ({visibleDays.length} يوم معروض)
                    </td>
                    <td className="px-3 py-3 font-semibold">
                      {hoursLabel(report.summary.totalActualHours)}
                    </td>
                    <td />
                    <td className="px-3 py-3 font-semibold">
                      {formatCurrencyAr(report.summary.totalBaseWage)}
                    </td>
                    <td className="px-3 py-3 text-warning">
                      {report.summary.totalBaseShortfall > 0
                        ? `فرق ناقص ${formatCurrencyAr(report.summary.totalBaseShortfall)}`
                        : '—'}
                    </td>
                    <td className="px-3 py-3 font-semibold text-destructive">
                      {formatCurrencyAr(report.summary.totalDeductions)}
                    </td>
                    <td className="px-3 py-3 font-semibold text-success">
                      {formatCurrencyAr(report.summary.totalTargetAmount)}
                    </td>
                    <td className="px-3 py-3 font-bold text-brand">
                      {formatCurrencyAr(report.summary.monthNet)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          <p className="text-[11px] text-muted-foreground leading-relaxed">
            * مرجع اليوم الكامل = سعر الساعة × الساعات المجدولة (أو اليومية الثابتة). صافي اليوم =
            الأساسي + التارجت − الخصومات − السلف المسجّلة في دفتر الموظف لنفس التاريخ.
            زر «راجع الحضور» يظهر للأيام اللي ساعات الحضور/الانصراف ممكن تأثر على الراتب — بعد التعديل
            بنعيد توليد أساسية اليوم ونحدّث الكشف.
          </p>
        </>
      )}

      {attendanceFix && report && (
        <SmartAttendanceFixDialog
          open={Boolean(attendanceFix)}
          onOpenChange={(open) => {
            if (!open) setAttendanceFix(null);
          }}
          branchId={attendanceFix.branchId}
          workDate={attendanceFix.workDate}
          empId={Number(employeeId)}
          empName={report.employee.name}
          ensureSessionBranch={ensureSessionBranch}
          onSaved={() => {
            const workDate = attendanceFix.workDate;
            const branchId = attendanceFix.branchId;
            setAttendanceFix(null);
            void refreshAfterAttendanceFix(workDate, branchId);
          }}
        />
      )}

    </div>
  );
}
