'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import ManagerDailyClose from '@/components/manager/ManagerDailyClose';
import ManagerClosingHistory from '@/components/manager/ManagerClosingHistory';
import {
  Users, Clock, CheckCircle2, AlertCircle,
  Loader2, RefreshCw, Save, CalendarDays, UserCheck,
  UserX, Coffee, Timer, UserPlus, Search, PauseCircle,
  AlertTriangle, Sunrise, ArrowLeftRight, CalendarOff,
  ChevronLeft, ChevronRight,
} from 'lucide-react';
import KpiCard from '@/components/shared/KpiCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getOperationalDate, shiftCalendarDate } from '@/lib/businessDate';
import { sqlTimeForInput } from '@/lib/timeUtils';
import {
  applyDefaultTimesToRow,
  applyNowTimesToRow,
} from '@/components/hr/attendance-row-time-fill';
import AttendanceBreaksDialog from '@/components/hr/AttendanceBreaksDialog';
import { TemporaryBranchTransferModal } from '@/components/operations/TemporaryBranchTransferModal';
import {
  detectCheckInPeriodMismatch,
  formatClockAr,
} from '@/lib/hr/attendance-checkin-period';
import {
  type AttendanceBreakInterval,
  computeNetWorkedHours,
  formatBreakMinutesLabel,
  sumBreakMinutes,
} from '@/lib/hr/attendance-breaks';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { shortBranchName } from '@/lib/hr/dailyPayrollClosingUi';
import { hrBranchPalette, parseHrBranchOptions, type HrBranchOption } from '@/lib/hr/hrBranchUi';
import {
  shortAttendanceBranchLabel,
  type AttendanceTransferContext,
} from '@/lib/hr/attendance-eligibility';

interface AttendanceSummary {
  total: number;
  present: number;
  late: number;
  absent: number;
  dayOff: number;
  pending: number;
  requiredCount: number;
}

interface AttendanceRow {
  EmpID: number;
  EmpName: string;
  BranchID?: number;
  BranchCode?: string;
  BranchName?: string;
  WorkDate: string;
  DayOfWeek: number;
  IsWorkingDay: boolean;
  isScheduledWorkingDay: boolean;
  isAttendanceRequired: boolean;
  isFreelance: boolean;
  expectedToday: boolean;
  displayReason: string | null;
  scheduleWarning: string | null;
  employmentTypeLabel: string | null;
  payrollMethodLabel: string | null;
  PayrollMethod?: string | null;
  dayOffPolicyLabel: string | null;
  ScheduledStartTime: string | null;
  ScheduledEndTime: string | null;
  DefaultCheckInTime: string | null;
  DefaultCheckOutTime: string | null;
  CheckInTime: string | null;
  CheckOutTime: string | null;
  Status: string;
  LateMinutes: number;
  EarlyLeaveMinutes: number;
  Notes: string;
  HasRecord: boolean;
  BreakMinutesTotal?: number;
  Breaks?: AttendanceBreakInterval[];
  BreakTimeMinutesTotal?: number;
  BreakTimes?: AttendanceBreakInterval[];
  transfer?: AttendanceTransferContext;
}

interface TransferSummary {
  count: number;
  transferredIn: number;
  transferredOut: number;
}

interface FreelancerOption {
  EmpID: number;
  EmpName: string;
  DefaultCheckInTime: string | null;
  HasAttendanceToday: boolean;
}

interface DayOffEmployeeOption {
  EmpID: number;
  EmpName: string;
  DefaultCheckInTime: string | null;
  DayOffReason: string;
}

const STATUS_OPTIONS = [
  { value: 'Pending',    label: 'لم يسجل',       color: 'bg-muted text-muted-foreground border-border' },
  { value: 'Present',    label: 'حاضر',           color: 'bg-success-soft text-success border-success/30' },
  { value: 'Late',       label: 'متأخر',          color: 'bg-warning-soft text-warning border-warning/30' },
  { value: 'Absent',     label: 'غائب',           color: 'bg-destructive-soft text-destructive border-destructive/30' },
  { value: 'DayOff',     label: 'إجازة',          color: 'bg-info-soft text-info border-info/30' },
  { value: 'EarlyLeave', label: 'انصراف مبكر',   color: 'bg-warning-soft text-warning border-warning/30' },
  { value: 'Excused',    label: 'إذن / بعذر',     color: 'bg-brand-soft text-brand border-brand/30' },
  { value: 'FreelanceAvailable', label: 'فري لانس', color: 'bg-info-soft text-info border-info/30' },
  { value: 'NotRequired', label: 'غير مطلوب',     color: 'bg-muted text-muted-foreground border-border' },
];

const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function isHourlyRow(row: AttendanceRow): boolean {
  return row.PayrollMethod === 'hourly' || row.payrollMethodLabel === 'بالساعة';
}

function rowBreaks(row: AttendanceRow): AttendanceBreakInterval[] {
  return Array.isArray(row.Breaks) ? row.Breaks : [];
}

function rowBreakTimes(row: AttendanceRow): AttendanceBreakInterval[] {
  return Array.isArray(row.BreakTimes) ? row.BreakTimes : [];
}

function getStatusConfig(status: string) {
  return STATUS_OPTIONS.find(s => s.value === status) || STATUS_OPTIONS[0];
}

function getCurrentTime(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function calcLate(checkIn: string | null, schedStart: string | null): number {
  if (!checkIn || !schedStart) return 0;
  const [ch, cm] = checkIn.split(':').map(Number);
  const [sh, sm] = schedStart.split(':').map(Number);
  const diff = (ch * 60 + cm) - (sh * 60 + sm);
  return diff > 0 ? diff : 0;
}

function EmploymentBadges({ row }: { row: AttendanceRow }) {
  return (
    <div className="flex flex-wrap gap-0.5 mt-0.5">
      {row.employmentTypeLabel && (
        <span className="text-[9px] px-1 py-0 rounded bg-muted text-muted-foreground border border-border">
          {row.employmentTypeLabel}
        </span>
      )}
      {row.payrollMethodLabel && (
        <span className="text-[9px] px-1 py-0 rounded bg-muted text-muted-foreground border border-border">
          {row.payrollMethodLabel}
        </span>
      )}
      {row.dayOffPolicyLabel && row.dayOffPolicyLabel !== '—' && (
        <span className="text-[9px] px-1 py-0 rounded bg-brand-soft text-brand border border-brand/20">
          {row.dayOffPolicyLabel}
        </span>
      )}
    </div>
  );
}

/** 'all' or a tenant branch code from the API `scopeOptions`. */
type EmployeeScopeFilter = string;

function attendanceRowKey(empId: number, branchId: number | null | undefined): string {
  return `${empId}|${branchId ?? 0}`;
}

function sameAttendanceRow(
  row: AttendanceRow,
  empId: number,
  branchId: number | null | undefined,
): boolean {
  if (row.EmpID !== empId) return false;
  if (branchId == null || !(branchId > 0)) return true;
  if (row.BranchID == null) return true;
  return Number(row.BranchID) === Number(branchId);
}

function branchBadge(
  row: Pick<AttendanceRow, 'BranchCode' | 'BranchName'>,
  branchCodes: readonly string[],
) {
  if (!row.BranchCode && !row.BranchName) return null;
  const code = String(row.BranchCode ?? '');
  const label = shortBranchName({
    branchCode: code || '—',
    branchName: row.BranchName || code || '—',
  });
  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border ${hrBranchPalette(code, branchCodes).badge}`}>
      {label}
    </span>
  );
}

function TodayBranchBadge({
  transfer,
  branchCodes,
}: {
  transfer?: AttendanceTransferContext;
  branchCodes: readonly string[];
}) {
  if (!transfer) return null;
  const branchTone = (code: string) => hrBranchPalette(code, branchCodes).badge;

  if (!transfer.isTransferredToday) {
    const label = shortAttendanceBranchLabel(transfer.operationalBranch);
    return (
      <span
        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border ${branchTone(transfer.operationalBranch.branchCode)}`}
        title="فرع اليوم"
        data-testid="attendance-today-branch-normal"
      >
        {label}
      </span>
    );
  }

  const baseLabel = shortAttendanceBranchLabel(transfer.baseBranch);
  const opLabel = shortAttendanceBranchLabel(transfer.operationalBranch);
  const windowLabel =
    transfer.transferStartTime || transfer.transferEndTime
      ? `${transfer.transferStartTime || '—'}–${transfer.transferEndTime || '—'}`
      : null;
  const scheduledTag = transfer.isScheduledTransfer ? (
    <span className="text-[9px] text-brand font-medium">مجدول</span>
  ) : null;

  return (
    <span className="inline-flex flex-wrap items-center gap-0.5" data-testid="attendance-today-branch-transferred">
      {scheduledTag}
      <span
        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border line-through opacity-60 ${branchTone(transfer.baseBranch.branchCode)}`}
        title="الفرع الأساسي"
      >
        {baseLabel}
      </span>
      <span className="text-[10px] text-warning">→</span>
      <span
        className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border border-warning/40 bg-warning-soft text-warning"
        title="فرع اليوم"
      >
        {opLabel}
      </span>
      {windowLabel ? (
        <span className="text-[9px] text-warning">{windowLabel}</span>
      ) : null}
    </span>
  );
}

export default function AttendancePanel({ managerWorkspace = false }: { managerWorkspace?: boolean }) {
  const [managerClosing, setManagerClosing] = useState(false);
  const [closingHistoryRevision, setClosingHistoryRevision] = useState(0);
  const searchParams = useSearchParams();
  const managerClosingMode = searchParams.get('managerClosing') === '1';
  const requestedDate = searchParams.get('date');
  const initialDate =
    requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
      ? requestedDate
      : getOperationalDate();
  const [date, setDate]               = useState(initialDate);
  const [employeeScope, setEmployeeScope] = useState<EmployeeScopeFilter>('all');
  const [scopeOptions, setScopeOptions] = useState<HrBranchOption[]>([]);
  const scopeCodes = useMemo(() => scopeOptions.map((o) => o.code), [scopeOptions]);
  const [attendance, setAttendance]   = useState<AttendanceRow[]>([]);
  const [summary, setSummary]         = useState<AttendanceSummary | null>(null);
  const [branchLabel, setBranchLabel] = useState<string | null>(null);
  const [sessionBranchId, setSessionBranchId] = useState<number | null>(null);
  const attendanceRequestId = useRef(0);
  const [loadedSelection, setLoadedSelection] = useState<string | null>(null);
  const [loading, setLoading]         = useState(true);
  const [error, setError]             = useState('');
  const [savingAll, setSavingAll]     = useState(false);
  const [savingKey, setSavingKey]     = useState<string | null>(null);
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const [successMsg, setSuccessMsg]   = useState('');
  const [dirty, setDirty]             = useState<Set<string>>(new Set());
  // Row keys where the operator explicitly confirmed a morning (AM) check-in
  // for a PM-default employee, silencing the mismatch guard.
  const [periodConfirmed, setPeriodConfirmed] = useState<Set<string>>(new Set());

  const [freelanceOpen, setFreelanceOpen]       = useState(false);
  const [freelanceQuery, setFreelanceQuery]     = useState('');
  const [freelanceList, setFreelanceList]       = useState<FreelancerOption[]>([]);
  const [freelanceLoading, setFreelanceLoading] = useState(false);
  const [selectedFreelancer, setSelectedFreelancer] = useState<FreelancerOption | null>(null);
  const [freelanceCheckIn, setFreelanceCheckIn] = useState(getCurrentTime());
  const [freelanceSaving, setFreelanceSaving]   = useState(false);
  const [freelanceAmConfirmed, setFreelanceAmConfirmed] = useState(false);
  const [breaksEmpId, setBreaksEmpId]           = useState<number | null>(null);
  const [breaksBranchId, setBreaksBranchId]     = useState<number | null>(null);
  const [breakTimesEmpId, setBreakTimesEmpId]   = useState<number | null>(null);
  const [breakTimesBranchId, setBreakTimesBranchId] = useState<number | null>(null);
  const [transferOpen, setTransferOpen]         = useState(false);
  const [transferEmpId, setTransferEmpId]       = useState<number | null>(null);
  const [transferSummary, setTransferSummary]   = useState<TransferSummary | null>(null);
  const [cancellingTransferKey, setCancellingTransferKey] = useState<string | null>(null);

  const [dayOffWorkOpen, setDayOffWorkOpen]         = useState(false);
  const [dayOffWorkQuery, setDayOffWorkQuery]       = useState('');
  const [dayOffWorkList, setDayOffWorkList]         = useState<DayOffEmployeeOption[]>([]);
  const [dayOffWorkLoading, setDayOffWorkLoading]   = useState(false);
  const [selectedDayOffEmp, setSelectedDayOffEmp]   = useState<DayOffEmployeeOption | null>(null);
  const [dayOffWorkSaving, setDayOffWorkSaving]     = useState(false);

  const managerClosingAttendance = managerClosingMode
    ? attendance.filter((row) => {
        const terminal = ['Absent', 'DayOff', 'Excused', 'NotRequired'].includes(row.Status);
        if (terminal) return false;
        if (row.Status === 'Pending') return true;
        if (row.isAttendanceRequired && !row.CheckInTime) return true;
        if (row.CheckInTime && !row.CheckOutTime) return true;
        return false;
      })
    : attendance;

  const ensureSessionBranch = useCallback(async (branchId: number) => {
    if (sessionBranchId === branchId) return true;
    setSwitchingBranch(true);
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
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'تعذر تبديل الفرع قبل حفظ الحضور');
      return false;
    } finally {
      setSwitchingBranch(false);
    }
  }, [sessionBranchId]);

  const fetchAttendance = useCallback(async (
    targetDate: string,
    scope: EmployeeScopeFilter = employeeScope,
    opts?: { preserveFeedback?: boolean },
  ) => {
    const requestId = ++attendanceRequestId.current;
    setLoadedSelection(null);
    setLoading(true);
    if (!opts?.preserveFeedback) {
      setError('');
      setSuccessMsg('');
    }
    setDirty(new Set());
    try {
      const res  = await fetch(
        `/api/admin/attendance?date=${encodeURIComponent(targetDate)}&employeeScope=${encodeURIComponent(scope)}`,
      );
      const data = await res.json();
      if (requestId !== attendanceRequestId.current) return;
      if (res.ok && data.success) {
        setLoadedSelection(`${targetDate}|${scope}`);
        setAttendance(data.attendance);
        setSummary(data.summary ?? null);
        setTransferSummary(data.transferSummary ?? null);
        setScopeOptions(parseHrBranchOptions(data.scopeOptions));
        if (data.employeeScope === 'all') {
          setBranchLabel('كل الفروع');
        } else {
          setBranchLabel(data.branches?.[0]?.branchCode ?? data.branchCode ?? data.branchName ?? null);
        }
        if (data.branchId != null) setSessionBranchId(Number(data.branchId));
      } else {
        setError(data.error || 'خطأ في تحميل البيانات');
      }
    } catch {
      if (requestId === attendanceRequestId.current) setError('خطأ في الاتصال بالخادم');
    } finally {
      if (requestId === attendanceRequestId.current) setLoading(false);
    }
  }, [employeeScope]);

  const handleEmployeeScopeChange = (scope: EmployeeScopeFilter) => {
    setEmployeeScope(scope);
    void fetchAttendance(date, scope);
  };

  const cancelTransfer = async (row: AttendanceRow) => {
    const key = `${row.EmpID}-${row.BranchID ?? 0}`;
    setCancellingTransferKey(key);
    setError('');
    try {
      const res = await fetch('/api/admin/hr/branch-transfer', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          empId: row.EmpID,
          workDate: date,
          reason: 'إلغاء النقل من صفحة الحضور',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'تعذر إلغاء النقل');
      }
      await fetchAttendance(date, employeeScope, { preserveFeedback: true });
      setSuccessMsg(`تم إلغاء نقل ${row.EmpName} — تم تحديث القائمة`);
      setTimeout(() => setSuccessMsg(''), 3000);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'تعذر إلغاء النقل');
    } finally {
      setCancellingTransferKey(null);
    }
  };

  const searchFreelancers = useCallback(async (query: string) => {
    setFreelanceLoading(true);
    try {
      const params = new URLSearchParams({ date });
      if (query.trim()) params.set('query', query.trim());
      const res = await fetch(`/api/admin/attendance/freelancers?${params}`);
      const data = await res.json();
      if (data.success) {
        setFreelanceList(data.freelancers.filter((f: FreelancerOption) => !f.HasAttendanceToday));
      }
    } catch {
      setFreelanceList([]);
    } finally {
      setFreelanceLoading(false);
    }
  }, [date]);

  useEffect(() => { fetchAttendance(date); }, [date, fetchAttendance]);

  useEffect(() => {
    if (!freelanceOpen) return;
    const timer = setTimeout(() => searchFreelancers(freelanceQuery), 300);
    return () => clearTimeout(timer);
  }, [freelanceOpen, freelanceQuery, searchFreelancers]);

  const openFreelanceModal = () => {
    setFreelanceQuery('');
    setSelectedFreelancer(null);
    setFreelanceCheckIn(getCurrentTime());
    setFreelanceAmConfirmed(false);
    setFreelanceOpen(true);
  };

  const freelancePeriodChk = selectedFreelancer
    ? detectCheckInPeriodMismatch(freelanceCheckIn, selectedFreelancer.DefaultCheckInTime)
    : null;
  const freelancePeriodWarned =
    !!freelancePeriodChk?.mismatch && !freelanceAmConfirmed;

  const saveFreelanceAttendance = async () => {
    if (!selectedFreelancer) return;
    if (freelancePeriodWarned) {
      setError(
        `ميعاد ${selectedFreelancer.EmpName} الافتراضي مساءً (${formatClockAr(
          freelancePeriodChk?.reference,
        )}) والمسجّل صباحًا (${formatClockAr(freelancePeriodChk?.checkIn)}). صحّح الوقت أو أكّد "صباحًا فعلاً".`,
      );
      return;
    }
    setFreelanceSaving(true); setError('');
    try {
      const res = await fetch('/api/admin/attendance', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          EmpID: selectedFreelancer.EmpID,
          WorkDate: date,
          CheckInTime: freelanceCheckIn || null,
          CheckOutTime: null,
          Status: 'Present',
          Notes: '',
        }),
      });
      const data = await res.json();
      if (data.success) {
        setFreelanceOpen(false);
        setSuccessMsg(`تم تسجيل حضور ${selectedFreelancer.EmpName}`);
        await fetchAttendance(date);
        setTimeout(() => setSuccessMsg(''), 3000);
      } else {
        setError(data.error || 'خطأ في الحفظ');
      }
    } catch {
      setError('خطأ في الاتصال بالخادم');
    } finally {
      setFreelanceSaving(false);
    }
  };

  const searchDayOffEmployees = useCallback(async (q: string) => {
    setDayOffWorkLoading(true);
    try {
      const params = new URLSearchParams({ date });
      if (q.trim()) params.set('query', q.trim());
      const res = await fetch(`/api/admin/attendance/day-off?${params}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setDayOffWorkList(data.employees || []);
      } else {
        setDayOffWorkList([]);
      }
    } catch {
      setDayOffWorkList([]);
    } finally {
      setDayOffWorkLoading(false);
    }
  }, [date]);

  useEffect(() => {
    if (!dayOffWorkOpen) return;
    const timer = setTimeout(() => searchDayOffEmployees(dayOffWorkQuery), 300);
    return () => clearTimeout(timer);
  }, [dayOffWorkOpen, dayOffWorkQuery, searchDayOffEmployees]);

  const openDayOffWorkModal = () => {
    setDayOffWorkQuery('');
    setSelectedDayOffEmp(null);
    setDayOffWorkOpen(true);
  };

  const saveDayOffWorkAttendance = async () => {
    if (!selectedDayOffEmp) return;
    setDayOffWorkSaving(true);
    setError('');
    try {
      const res = await fetch('/api/admin/attendance/work-on-day-off', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          empId: selectedDayOffEmp.EmpID,
          date,
          reason: 'نزل يشتغل يوم إجازته',
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setDayOffWorkOpen(false);
        setSuccessMsg(`تم تسجيل حضور ${selectedDayOffEmp.EmpName} (يوم إجازة)`);
        await fetchAttendance(date);
        setTimeout(() => setSuccessMsg(''), 3500);
      } else {
        setError(data.error || 'فشل تسجيل الحضور في يوم الإجازة');
      }
    } catch {
      setError('خطأ في الاتصال بالخادم');
    } finally {
      setDayOffWorkSaving(false);
    }
  };

  const updateRow = (
    empId: number,
    branchId: number | null | undefined,
    field: string,
    value: string | null,
  ) => {
    const key = attendanceRowKey(empId, branchId);
    setAttendance(prev => prev.map(row => {
      if (!sameAttendanceRow(row, empId, branchId)) return row;
      const updated = { ...row, [field]: value };
      if (field === 'CheckInTime' && value) {
        const manualStatuses = ['Absent', 'DayOff', 'Excused'];
        if (!manualStatuses.includes(updated.Status)) {
          const late = calcLate(value, updated.ScheduledStartTime);
          updated.LateMinutes = late;
          updated.Status = late > 0 ? 'Late' : 'Present';
        }
      }
      return updated;
    }));
    setDirty(prev => new Set(prev).add(key));
    // A fresh check-in value must be re-validated: drop any prior confirmation.
    if (field === 'CheckInTime') {
      setPeriodConfirmed(prev => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const periodCheckFor = (row: AttendanceRow) =>
    detectCheckInPeriodMismatch(
      row.CheckInTime,
      row.DefaultCheckInTime ?? row.ScheduledStartTime,
    );

  const showPeriodWarning = (row: AttendanceRow) =>
    periodCheckFor(row).mismatch &&
    !periodConfirmed.has(attendanceRowKey(row.EmpID, row.BranchID));

  const fixCheckInPeriod = (
    empId: number,
    branchId: number | null | undefined,
    suggested: string,
  ) => {
    updateRow(empId, branchId, 'CheckInTime', suggested);
  };

  const confirmMorningCheckIn = (empId: number, branchId: number | null | undefined) => {
    setPeriodConfirmed(prev => new Set(prev).add(attendanceRowKey(empId, branchId)));
  };

  const autoFillDefaultTimes = (empId: number, branchId: number | null | undefined) => {
    setAttendance(prev => prev.map(row =>
      !sameAttendanceRow(row, empId, branchId) ? row : applyDefaultTimesToRow(row)
    ));
    setDirty(prev => new Set(prev).add(attendanceRowKey(empId, branchId)));
  };

  const fillNowTimes = (empId: number, branchId: number | null | undefined) => {
    const now = getCurrentTime();
    setAttendance(prev => prev.map(row =>
      !sameAttendanceRow(row, empId, branchId) ? row : applyNowTimesToRow(row, now)
    ));
    setDirty(prev => new Set(prev).add(attendanceRowKey(empId, branchId)));
  };

  const updateBreaks = (
    empId: number,
    branchId: number | null | undefined,
    breaks: AttendanceBreakInterval[],
  ) => {
    const total = sumBreakMinutes(breaks);
    setAttendance(prev => prev.map(row =>
      !sameAttendanceRow(row, empId, branchId)
        ? row
        : { ...row, Breaks: breaks, BreakMinutesTotal: total },
    ));
    setDirty(prev => new Set(prev).add(attendanceRowKey(empId, branchId)));
  };

  const updateBreakTimes = (
    empId: number,
    branchId: number | null | undefined,
    breakTimes: AttendanceBreakInterval[],
  ) => {
    const total = sumBreakMinutes(breakTimes);
    setAttendance(prev => prev.map(row =>
      !sameAttendanceRow(row, empId, branchId)
        ? row
        : { ...row, BreakTimes: breakTimes, BreakTimeMinutesTotal: total },
    ));
    setDirty(prev => new Set(prev).add(attendanceRowKey(empId, branchId)));
  };

  const saveSingle = async (empId: number, branchId: number | null | undefined) => {
    const row = attendance.find(r => sameAttendanceRow(r, empId, branchId));
    if (!row) return;
    const key = attendanceRowKey(empId, row.BranchID ?? branchId);
    if (showPeriodWarning(row)) {
      const chk = periodCheckFor(row);
      setError(
        `ميعاد ${row.EmpName} الافتراضي مساءً (${formatClockAr(chk.reference)}) والمسجّل صباحًا (${formatClockAr(chk.checkIn)}). صحّح الوقت أو أكّد "صباحًا فعلاً".`,
      );
      return;
    }
    const targetBranchId = row.BranchID ?? sessionBranchId;
    if (targetBranchId == null) {
      setError('لا يمكن الحفظ بدون BranchID للصف');
      return;
    }
    setSavingKey(key); setError(''); setSuccessMsg('');
    try {
      const switched = await ensureSessionBranch(targetBranchId);
      if (!switched) return;
      const res  = await fetch('/api/admin/attendance', {
        method:  'PUT',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({
          EmpID: row.EmpID,
          WorkDate: date,
          CheckInTime: row.CheckInTime || null,
          CheckOutTime: row.CheckOutTime || null,
          Status: row.Status,
          Notes: row.Notes || '',
          Breaks: isHourlyRow(row) ? rowBreaks(row) : [],
          BreakTimes: isHourlyRow(row) ? rowBreakTimes(row) : [],
        }),
      });
      const data = await res.json();
      if (data.success) {
        setSuccessMsg(`تم حفظ حضور ${row.EmpName}`);
        setDirty(prev => { const n = new Set(prev); n.delete(key); return n; });
        setAttendance(prev => prev.map(r =>
          sameAttendanceRow(r, empId, row.BranchID)
            ? {
                ...r,
                HasRecord: true,
                LateMinutes: data.data.LateMinutes,
                EarlyLeaveMinutes: data.data.EarlyLeaveMinutes,
                Status: data.data.Status,
                BreakMinutesTotal: data.data.BreakMinutesTotal ?? r.BreakMinutesTotal ?? 0,
                Breaks: data.data.Breaks ?? r.Breaks ?? [],
                BreakTimeMinutesTotal:
                  data.data.BreakTimeMinutesTotal ?? r.BreakTimeMinutesTotal ?? 0,
                BreakTimes: data.data.BreakTimes ?? r.BreakTimes ?? [],
              }
            : r,
        ));
        setTimeout(() => setSuccessMsg(''), 3000);
      } else {
        setError(data.error || 'خطأ في الحفظ');
      }
    } catch { setError('خطأ في الاتصال بالخادم'); }
    finally { setSavingKey(null); }
  };

  const saveAll = async () => {
    const flagged = attendance.filter(showPeriodWarning);
    if (flagged.length > 0) {
      const names = flagged.map(r => r.EmpName).join('، ');
      setError(
        `في موظفين مواعيدهم مساءً ومسجّل لهم حضور صباحًا: ${names}. صحّح الوقت أو أكّد "صباحًا فعلاً" قبل الحفظ.`,
      );
      return;
    }
    setSavingAll(true); setError(''); setSuccessMsg('');
    try {
      const byBranch = new Map<number, AttendanceRow[]>();
      for (const row of attendance) {
        const bid = row.BranchID ?? sessionBranchId;
        if (bid == null) continue;
        const list = byBranch.get(bid) ?? [];
        list.push(row);
        byBranch.set(bid, list);
      }
      if (byBranch.size === 0) {
        setError('لا توجد صفوف للحفظ');
        return;
      }

      let savedCount = 0;
      let insertedCount = 0;
      let updatedCount = 0;
      for (const [branchId, rows] of byBranch) {
        const switched = await ensureSessionBranch(branchId);
        if (!switched) return;
        const items = rows.map(row => ({
          EmpID: row.EmpID,
          CheckInTime: row.CheckInTime || null,
          CheckOutTime: row.CheckOutTime || null,
          Status: row.Status,
          Notes: row.Notes || '',
          Breaks: isHourlyRow(row) ? rowBreaks(row) : [],
          BreakTimes: isHourlyRow(row) ? rowBreakTimes(row) : [],
        }));
        const res  = await fetch('/api/admin/attendance/bulk', {
          method:  'PUT',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ WorkDate: date, items }),
        });
        const data = await res.json();
        if (!data.success) {
          setError(data.error || `خطأ في حفظ فرع #${branchId}`);
          return;
        }
        savedCount += Number(data.summary?.savedCount ?? 0);
        insertedCount += Number(data.summary?.insertedCount ?? 0);
        updatedCount += Number(data.summary?.updatedCount ?? 0);
      }

      setSuccessMsg(`تم الحفظ: ${savedCount} موظف (${insertedCount} جديد، ${updatedCount} تحديث)`);
      setDirty(new Set());
      await fetchAttendance(date);
      setTimeout(() => setSuccessMsg(''), 5000);
    } catch { setError('خطأ في الاتصال بالخادم'); }
    finally { setSavingAll(false); }
  };

  const total   = summary?.total ?? attendance.length;
  const present = summary?.present ?? attendance.filter(r => r.isAttendanceRequired && r.Status === 'Present').length;
  const late    = summary?.late ?? attendance.filter(r => r.isAttendanceRequired && r.Status === 'Late').length;
  const absent  = summary?.absent ?? attendance.filter(r => r.isAttendanceRequired && r.Status === 'Absent').length;
  const dayOff  = summary?.dayOff ?? attendance.filter(r => r.Status === 'DayOff' || r.Status === 'Excused').length;
  const pending = summary?.pending ?? attendance.filter(r => r.isAttendanceRequired && r.Status === 'Pending').length;

  return (
    <fieldset disabled={managerClosing} className="min-w-0 space-y-5">
      {managerWorkspace && <ManagerClosingHistory workDate={date} revision={closingHistoryRevision} />}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <CalendarDays className="w-4 h-4 text-warning" />
          <span>تسجيل حضور وتأخيرات الموظفين يوميًا</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 mr-auto">
          <Button
            type="button"
            variant="outline"
            onClick={() => setDate(shiftCalendarDate(date, -1))}
            disabled={loading}
            className="border-border text-foreground hover:bg-surface-muted h-11 w-11 p-0 md:h-9 md:w-9"
            aria-label="اليوم السابق"
            data-testid="attendance-prev-day"
            title="اليوم السابق"
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
          <Input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="bg-card border-border text-foreground w-40 h-11 text-base md:w-44 md:h-9 md:text-sm"
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => setDate(shiftCalendarDate(date, 1))}
            disabled={loading}
            className="border-border text-foreground hover:bg-surface-muted h-11 w-11 p-0 md:h-9 md:w-9"
            aria-label="اليوم التالي"
            data-testid="attendance-next-day"
            title="اليوم التالي"
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <Button variant="outline" onClick={() => setDate(getOperationalDate())}
            className="border-border text-foreground hover:bg-surface-muted min-h-11 md:min-h-0 md:h-9 text-xs gap-1">
            <CalendarDays className="w-3.5 h-3.5" />اليوم
          </Button>
          <Button variant="outline" onClick={() => fetchAttendance(date)} disabled={loading}
            className="border-border text-foreground hover:bg-surface-muted h-11 w-11 p-0 md:h-9 md:w-9">
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
          </Button>
          <Button onClick={openFreelanceModal} data-testid="add-freelance-attendance"
            className="min-h-11 md:min-h-0 md:h-9 text-xs gap-1 bg-info-soft text-info border border-info/30 hover:bg-info/20">
            <UserPlus className="w-3.5 h-3.5" />
            إضافة فري لانس للحضور
          </Button>
          <Button
            type="button"
            onClick={openDayOffWorkModal}
            data-testid="add-day-off-work-attendance"
            title="إضافة موظف أجازته اليوم ونزل يشتغل"
            className="min-h-11 md:min-h-0 md:h-9 text-xs gap-1 bg-brand-soft text-brand border border-brand/30 hover:bg-brand/20"
          >
            <CalendarOff className="w-3.5 h-3.5" />
            إضافة موظف أجازته اليوم
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setTransferEmpId(null);
              setTransferOpen(true);
            }}
            data-testid="attendance-temporary-transfer"
            title="نقل موظف ليوم واحد لفرع آخر بدون تعديل الجدول الأسبوعي"
            className="min-h-11 md:min-h-0 md:h-9 text-xs gap-1 border-warning/35 bg-warning-soft text-warning hover:bg-warning/20"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            نقل موظف اليوم
          </Button>
        </div>
      </div>

      {transferSummary && transferSummary.count > 0 ? (
        <div
          className="rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning"
          data-testid="attendance-transfer-banner"
        >
          <div className="flex flex-wrap items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-warning shrink-0" />
            <span>
              اليوم:{' '}
              <strong className="text-foreground">{transferSummary.count}</strong>{' '}
              موظف{transferSummary.count === 1 ? '' : 'ين'} منقول
              {transferSummary.transferredIn > 0 ? (
                <span className="text-warning">
                  {' '}({transferSummary.transferredIn} وصل{transferSummary.transferredIn === 1 ? '' : 'وا'} لفرع آخر)
                </span>
              ) : null}
              {transferSummary.transferredOut > 0 ? (
                <span className="text-warning">
                  {' '}({transferSummary.transferredOut} في فرع تاني)
                </span>
              ) : null}
            </span>
          </div>
        </div>
      ) : null}

      <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-2">
        <span>
          {DAY_NAMES[new Date(date + 'T12:00:00Z').getDay()]} — <bdi className="tabular-nums">{date}</bdi>
          {branchLabel ? (
            <span className="mr-2 text-success">· عرض: {branchLabel}</span>
          ) : null}
          {summary?.requiredCount != null && (
            <span className="mr-2 text-muted-foreground">({summary.requiredCount} مطلوب الحضور)</span>
          )}
        </span>
        <span className="text-muted-foreground">|</span>
        <span className="text-muted-foreground">عرض الموظفين</span>
        {[
          { id: 'all', label: 'كل الفروع' },
          ...scopeOptions.map((o) => ({ id: o.code, label: o.label })),
        ].map((opt) => (
          <Button
            key={opt.id}
            type="button"
            size="sm"
            variant={employeeScope === opt.id ? 'default' : 'outline'}
            className={
              employeeScope === opt.id
                ? 'min-h-11 px-3 md:min-h-0 md:h-7 text-[11px] bg-primary text-primary-foreground hover:bg-primary-hover'
                : 'min-h-11 px-3 md:min-h-0 md:h-7 text-[11px] border-border text-foreground'
            }
            disabled={loading || switchingBranch}
            onClick={() => handleEmployeeScopeChange(opt.id)}
            data-testid={`attendance-scope-${opt.id}`}
          >
            {opt.label}
          </Button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        <KpiCard title="إجمالي الموظفين" value={total}   icon={<Users className="w-5 h-5" />} variant="default" />
        <KpiCard title="الحاضرين"         value={present} icon={<UserCheck className="w-5 h-5" />} variant="success" />
        <KpiCard title="المتأخرين"         value={late}    icon={<Timer className="w-5 h-5" />} variant="warning" />
        <KpiCard title="الغائبين"          value={absent}  icon={<UserX className="w-5 h-5" />} variant="danger" />
        <KpiCard title="الإجازات / أذون"  value={dayOff}  icon={<Coffee className="w-5 h-5" />} variant="primary" />
        <KpiCard title="لم يسجل"          value={pending} icon={<Clock className="w-5 h-5" />} variant="default" />
      </div>

      {error && (
        <div className="flex items-center gap-3 p-4 bg-destructive-soft border border-destructive/30 rounded-xl text-destructive">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span className="text-sm">{error}</span>
        </div>
      )}
      {successMsg && (
        <div className="flex items-center gap-3 p-4 bg-success-soft border border-success/30 rounded-xl text-success">
          <CheckCircle2 className="w-5 h-5 shrink-0" />
          <span className="text-sm">{successMsg}</span>
        </div>
      )}

            {/* Mobile cards (<md): same rows/handlers as the table below. Inputs bind
          the same row state via updateRow; testids are -mobile suffixed so the
          desktop ids stay unique in the DOM. */}
      <div className="space-y-3 md:hidden" aria-label="قائمة الحضور">
        {loading ? (
          <div className="rounded-xl border border-border bg-card p-12 text-center">
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-muted-foreground" />
            <p className="mt-2 text-sm text-muted-foreground">جاري تحميل البيانات...</p>
          </div>
        ) : managerClosingAttendance.length === 0 ? (
          <div className="rounded-xl border border-border bg-card p-12 text-center text-muted-foreground">
            {managerClosingMode ? 'تم تقفيل كل حالات الحضور لهذا اليوم ✓' : 'لا يوجد موظفون متوقع حضورهم اليوم'}
          </div>
        ) : managerClosingAttendance.map((row) => {
          const rowBranchId = row.BranchID ?? null;
          const key = attendanceRowKey(row.EmpID, rowBranchId);
          const statusCfg = getStatusConfig(row.Status);
          const isDirty = dirty.has(key);
          const isSaving = savingKey === key;
          const hourly = isHourlyRow(row);
          const breaks = rowBreaks(row);
          const breakMins = row.BreakMinutesTotal ?? sumBreakMinutes(breaks);
          const breakTimes = rowBreakTimes(row);
          const breakTimeMins = row.BreakTimeMinutesTotal ?? sumBreakMinutes(breakTimes);
          const netHours = hourly
            ? computeNetWorkedHours(row.CheckInTime, row.CheckOutTime, breaks, breakMins)
            : null;
          const periodChk = periodCheckFor(row);
          const periodWarned = periodChk.mismatch && !periodConfirmed.has(key);
          const isCancellingTransfer = cancellingTransferKey === key;
          const hasSummary =
            (hourly && netHours != null) || row.LateMinutes > 0 || row.EarlyLeaveMinutes > 0 ||
            (hourly && breakMins > 0) || (hourly && breakTimeMins > 0);
          return (
            <article
              key={key}
              className={`space-y-3 rounded-xl border border-border bg-card p-4 ${isDirty ? 'bg-warning-soft' : ''}`}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-foreground">{row.EmpName}</span>
                  {employeeScope === 'all' ? branchBadge(row, scopeCodes) : null}
                  <TodayBranchBadge transfer={row.transfer} branchCodes={scopeCodes} />
                  {isDirty && (
                    <span className="rounded-full border border-warning/40 bg-warning-soft px-2 py-0.5 text-[10px] font-medium text-warning">
                      تعديل غير محفوظ
                    </span>
                  )}
                </div>
                <div className={`mt-0.5 text-[11px] ${row.scheduleWarning ? 'text-warning' : row.transfer?.isTransferredToday ? 'text-warning' : 'text-muted-foreground'}`}>
                  {row.displayReason || (row.isScheduledWorkingDay ? 'يوم عمل' : 'إجازة') || row.scheduleWarning}
                  {(row.ScheduledStartTime || row.ScheduledEndTime) ? (
                    <span className="text-muted-foreground">
                      {' · '}
                      <bdi dir="ltr" className="tabular-nums">
                        {row.ScheduledStartTime || '--:--'}–{row.ScheduledEndTime || '--:--'}
                      </bdi>
                    </span>
                  ) : null}
                </div>
                <EmploymentBadges row={row} />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor={`attendance-checkin-mobile-input-${row.EmpID}`} className="mb-1 block text-[11px] text-muted-foreground">حضور</label>
                  <Input
                    id={`attendance-checkin-mobile-input-${row.EmpID}`}
                    type="time"
                    dir="ltr"
                    value={sqlTimeForInput(row.CheckInTime)}
                    onChange={(e) => updateRow(row.EmpID, rowBranchId, 'CheckInTime', e.target.value || null)}
                    data-testid={`attendance-checkin-mobile-${row.EmpID}`}
                    aria-invalid={periodWarned}
                    className={`h-11 w-full bg-muted px-2 text-center text-base tabular-nums text-foreground ${
                      periodWarned
                        ? 'border-warning/30 ring-1 ring-warning/40 focus-visible:ring-warning/30'
                        : 'border-border'
                    }`}
                  />
                </div>
                <div>
                  <label htmlFor={`attendance-checkout-mobile-input-${row.EmpID}`} className="mb-1 block text-[11px] text-muted-foreground">انصراف</label>
                  <Input
                    id={`attendance-checkout-mobile-input-${row.EmpID}`}
                    type="time"
                    dir="ltr"
                    value={sqlTimeForInput(row.CheckOutTime)}
                    onChange={(e) => updateRow(row.EmpID, rowBranchId, 'CheckOutTime', e.target.value || null)}
                    data-testid={`attendance-checkout-mobile-${row.EmpID}`}
                    className="h-11 w-full border-border bg-muted px-2 text-center text-base tabular-nums text-foreground"
                  />
                </div>
              </div>

              {periodWarned && (
                <div
                  data-testid={`attendance-period-warning-mobile-${row.EmpID}`}
                  className="rounded-lg border border-warning/40 bg-warning-soft p-2 text-xs text-warning"
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>ميعاده مساءً (<bdi>{formatClockAr(periodChk.reference)}</bdi>) — متأكد إنه صباحًا؟</span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {periodChk.suggested && (
                      <button
                        type="button"
                        onClick={() => fixCheckInPeriod(row.EmpID, rowBranchId, periodChk.suggested!)}
                        data-testid={`attendance-period-fix-mobile-${row.EmpID}`}
                        className="min-h-11 flex-1 rounded-md bg-warning px-3 font-bold text-warning-foreground hover:bg-warning/90"
                      >
                        صحّح لـ <bdi>{formatClockAr(periodChk.suggested)}</bdi>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => confirmMorningCheckIn(row.EmpID, rowBranchId)}
                      data-testid={`attendance-period-confirm-mobile-${row.EmpID}`}
                      className="min-h-11 flex-1 rounded-md border border-warning/40 px-3 text-warning hover:bg-warning/20"
                    >
                      صباحًا فعلاً
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 items-start gap-2">
                <div>
                  <span className="mb-1 block text-[11px] text-muted-foreground">الحالة</span>
                  <Select value={row.Status} onValueChange={(val) => updateRow(row.EmpID, rowBranchId, 'Status', val)}>
                    <SelectTrigger
                      data-testid={`attendance-status-mobile-${row.EmpID}`}
                      className={`h-11 w-full rounded-lg border px-2 text-sm ${statusCfg.color}`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="border-border bg-card">
                      {STATUS_OPTIONS.filter(o => !['FreelanceAvailable', 'NotRequired'].includes(o.value)).map(opt => (
                        <SelectItem key={opt.value} value={opt.value} className="min-h-11 text-sm text-foreground">{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <span className="mb-1 block text-[11px] text-muted-foreground">ملخص</span>
                  <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-border bg-muted/40 px-2 py-1.5 text-[11px] text-muted-foreground">
                    {hourly && netHours != null ? (
                      <span className="font-semibold text-info" data-testid={`net-hours-mobile-${row.EmpID}`}>
                        <bdi className="tabular-nums">{netHours.toFixed(2)}</bdi> س
                      </span>
                    ) : null}
                    {row.LateMinutes > 0 ? <span className="text-warning">تأخير <bdi className="tabular-nums">{row.LateMinutes}</bdi>د</span> : null}
                    {row.EarlyLeaveMinutes > 0 ? <span className="text-warning">مبكر <bdi className="tabular-nums">{row.EarlyLeaveMinutes}</bdi>د</span> : null}
                    {hourly && breakMins > 0 ? <span className="text-warning">مستقطع {formatBreakMinutesLabel(breakMins)}</span> : null}
                    {hourly && breakTimeMins > 0 ? <span className="text-success">بريك {formatBreakMinutesLabel(breakTimeMins)}</span> : null}
                    {!hasSummary ? <span>—</span> : null}
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor={`attendance-notes-mobile-input-${row.EmpID}`} className="mb-1 block text-[11px] text-muted-foreground">ملاحظات</label>
                <Input
                  id={`attendance-notes-mobile-input-${row.EmpID}`}
                  value={row.Notes || ''}
                  onChange={(e) => updateRow(row.EmpID, rowBranchId, 'Notes', e.target.value)}
                  placeholder="…"
                  data-testid={`attendance-notes-mobile-${row.EmpID}`}
                  className="h-11 w-full min-w-0 border-border bg-muted text-base text-foreground placeholder:text-muted-foreground"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button" size="sm" variant="outline"
                  onClick={() => autoFillDefaultTimes(row.EmpID, rowBranchId)}
                  data-testid={`attendance-fill-default-mobile-${row.EmpID}`}
                  disabled={!row.DefaultCheckInTime && !row.DefaultCheckOutTime}
                  className="min-h-11 flex-1 gap-1 text-xs text-info"
                >
                  <span className="font-bold">D</span> افتراضي
                </Button>
                <Button
                  type="button" size="sm" variant="outline"
                  onClick={() => fillNowTimes(row.EmpID, rowBranchId)}
                  data-testid={`attendance-fill-now-mobile-${row.EmpID}`}
                  disabled={!!row.CheckInTime && !!row.CheckOutTime}
                  className="min-h-11 flex-1 gap-1 text-xs text-brand"
                >
                  <span className="font-bold">N</span> الآن
                </Button>
                {hourly && (
                  <Button
                    type="button" size="sm" variant="outline"
                    onClick={() => { setBreaksEmpId(row.EmpID); setBreaksBranchId(rowBranchId); }}
                    data-testid={`attendance-breaks-mobile-${row.EmpID}`}
                    className={`min-h-11 flex-1 gap-1 text-xs ${breakMins > 0 ? 'text-warning' : 'text-muted-foreground'}`}
                  >
                    <PauseCircle className="h-3.5 w-3.5" /> مستقطع
                  </Button>
                )}
                {hourly && (
                  <Button
                    type="button" size="sm" variant="outline"
                    onClick={() => { setBreakTimesEmpId(row.EmpID); setBreakTimesBranchId(rowBranchId); }}
                    data-testid={`attendance-break-times-mobile-${row.EmpID}`}
                    className={`min-h-11 flex-1 gap-1 text-xs ${breakTimeMins > 0 ? 'text-success' : 'text-muted-foreground'}`}
                  >
                    <Coffee className="h-3.5 w-3.5" /> بريك
                  </Button>
                )}
                <Button
                  type="button" size="sm" variant="outline"
                  onClick={() => { setTransferEmpId(row.EmpID); setTransferOpen(true); }}
                  data-testid={`attendance-transfer-mobile-${row.EmpID}`}
                  className="min-h-11 flex-1 gap-1 text-xs text-warning"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" /> نقل اليوم
                </Button>
                {row.transfer?.isTransferredToday && row.transfer.transferId ? (
                  <Button
                    type="button" size="sm" variant="outline"
                    onClick={() => void cancelTransfer(row)}
                    disabled={isCancellingTransfer || switchingBranch}
                    data-testid={`attendance-cancel-transfer-mobile-${row.EmpID}`}
                    className="min-h-11 flex-1 gap-1 text-xs text-destructive"
                  >
                    {isCancellingTransfer
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : <UserX className="h-3.5 w-3.5" />}
                    إلغاء النقل
                  </Button>
                ) : null}
                <Button
                  type="button" size="sm"
                  onClick={() => void saveSingle(row.EmpID, rowBranchId)}
                  disabled={isSaving || !isDirty || switchingBranch}
                  data-testid={`attendance-save-mobile-${row.EmpID}`}
                  className="min-h-11 w-full gap-1 text-sm"
                >
                  {isSaving
                    ? <Loader2 className="h-4 w-4 animate-spin" />
                    : <Save className="h-4 w-4" />}
                  حفظ
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      <div className="hidden bg-card border border-border rounded-xl overflow-x-auto overscroll-x-contain md:block">
        <table className="w-full min-w-[640px] table-fixed border-collapse text-sm">
          <colgroup>
            <col className="w-[22%]" />
            <col className="w-[12%]" />
            <col className="w-[12%]" />
            <col className="w-[14%]" />
            <col className="w-[16%]" />
            <col className="w-[12%]" />
            <col className="w-[12%]" />
          </colgroup>
          <thead>
            <tr className="border-b border-border bg-background">
              <th className="text-right px-2 py-2.5 text-[11px] text-muted-foreground font-semibold">الموظف</th>
              <th className="text-center px-1 py-2.5 text-[11px] text-muted-foreground font-semibold">حضور</th>
              <th className="text-center px-1 py-2.5 text-[11px] text-muted-foreground font-semibold">انصراف</th>
              <th className="text-center px-1 py-2.5 text-[11px] text-muted-foreground font-semibold">الحالة</th>
              <th className="text-center px-1 py-2.5 text-[11px] text-muted-foreground font-semibold">ملخص</th>
              <th className="text-right px-1 py-2.5 text-[11px] text-muted-foreground font-semibold">ملاحظات</th>
              <th className="text-center px-1 py-2.5 text-[11px] text-muted-foreground font-semibold sticky left-0 bg-background z-10">إجراءات</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="text-center p-12">
                <Loader2 className="w-8 h-8 animate-spin mx-auto text-muted-foreground" />
                <p className="mt-2 text-muted-foreground text-sm">جاري تحميل البيانات...</p>
              </td></tr>
            ) : managerClosingAttendance.length === 0 ? (
              <tr><td colSpan={7} className="text-center p-12 text-muted-foreground">
                {managerClosingMode ? 'تم تقفيل كل حالات الحضور لهذا اليوم ✓' : 'لا يوجد موظفون متوقع حضورهم اليوم'}
              </td></tr>
            ) : managerClosingAttendance.map((row) => {
              const rowBranchId = row.BranchID ?? null;
              const key = attendanceRowKey(row.EmpID, rowBranchId);
              const statusCfg = getStatusConfig(row.Status);
              const isDirty   = dirty.has(key);
              const isSaving  = savingKey === key;
              const hourly    = isHourlyRow(row);
              const breaks    = rowBreaks(row);
              const breakMins = row.BreakMinutesTotal ?? sumBreakMinutes(breaks);
              const breakTimes = rowBreakTimes(row);
              const breakTimeMins =
                row.BreakTimeMinutesTotal ?? sumBreakMinutes(breakTimes);
              const netHours  = hourly
                ? computeNetWorkedHours(row.CheckInTime, row.CheckOutTime, breaks, breakMins)
                : null;
              const periodChk    = periodCheckFor(row);
              const periodWarned = periodChk.mismatch && !periodConfirmed.has(key);
              const isCancellingTransfer = cancellingTransferKey === key;
              return (
                <tr key={key}
                  className={`border-b border-border hover:bg-surface-muted transition-colors ${isDirty ? 'bg-warning-soft' : ''}`}>
                  <td className="px-2 py-2 align-top">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="font-semibold text-foreground text-sm truncate max-w-[9rem]">{row.EmpName}</span>
                        {employeeScope === 'all' ? branchBadge(row, scopeCodes) : null}
                        <TodayBranchBadge transfer={row.transfer} branchCodes={scopeCodes} />
                      </div>
                      <div className={`text-[10px] mt-0.5 ${row.scheduleWarning ? 'text-warning' : row.transfer?.isTransferredToday ? 'text-warning' : 'text-muted-foreground'}`}>
                        {row.displayReason || (row.isScheduledWorkingDay ? 'يوم عمل' : 'إجازة') || row.scheduleWarning}
                        {(row.ScheduledStartTime || row.ScheduledEndTime) ? (
                          <span className="text-muted-foreground"> · {row.ScheduledStartTime || '--:--'}–{row.ScheduledEndTime || '--:--'}</span>
                        ) : null}
                      </div>
                      <EmploymentBadges row={row} />
                    </div>
                  </td>
                  <td className="text-center px-1 py-2 align-top">
                    <Input type="time" value={sqlTimeForInput(row.CheckInTime)}
                      onChange={(e) => updateRow(row.EmpID, rowBranchId, 'CheckInTime', e.target.value || null)}
                      data-testid={`attendance-checkin-${row.EmpID}`}
                      aria-invalid={periodWarned}
                      className={`bg-muted text-foreground h-8 w-full max-w-[6.5rem] mx-auto text-center text-[11px] px-1 ${
                        periodWarned
                          ? 'border-warning/30 ring-1 ring-warning/40 focus-visible:ring-warning/30'
                          : 'border-border'
                      }`} />
                    {periodWarned && (
                      <div
                        data-testid={`attendance-period-warning-${row.EmpID}`}
                        className="mt-1 mx-auto max-w-[8.5rem] rounded-md border border-warning/40 bg-warning-soft p-1 text-[9px] leading-snug text-warning"
                      >
                        <div className="flex items-center justify-center gap-0.5 font-semibold">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>مساءً ({formatClockAr(periodChk.reference)})</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center justify-center gap-0.5">
                          {periodChk.suggested && (
                            <button
                              type="button"
                              onClick={() => fixCheckInPeriod(row.EmpID, rowBranchId, periodChk.suggested!)}
                              data-testid={`attendance-period-fix-${row.EmpID}`}
                              className="rounded px-1 py-0.5 bg-warning font-bold text-warning-foreground hover:bg-warning/90"
                            >
                              {formatClockAr(periodChk.suggested)}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => confirmMorningCheckIn(row.EmpID, rowBranchId)}
                            data-testid={`attendance-period-confirm-${row.EmpID}`}
                            className="rounded border border-warning/40 px-1 py-0.5 text-warning hover:bg-warning/20"
                          >
                            صباحًا
                          </button>
                        </div>
                      </div>
                    )}
                  </td>
                  <td className="text-center px-1 py-2 align-top">
                    <Input type="time" value={sqlTimeForInput(row.CheckOutTime)}
                      onChange={(e) => updateRow(row.EmpID, rowBranchId, 'CheckOutTime', e.target.value || null)}
                      className="bg-muted border-border text-foreground h-8 w-full max-w-[6.5rem] mx-auto text-center text-[11px] px-1" />
                  </td>
                  <td className="text-center px-1 py-2 align-top">
                    <Select value={row.Status} onValueChange={(val) => updateRow(row.EmpID, rowBranchId, 'Status', val)}>
                      <SelectTrigger className={`h-8 w-full max-w-[7.5rem] mx-auto text-[11px] border rounded-lg px-2 ${statusCfg.color}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-card border-border">
                        {STATUS_OPTIONS.filter(o => !['FreelanceAvailable', 'NotRequired'].includes(o.value)).map(opt => (
                          <SelectItem key={opt.value} value={opt.value} className="text-foreground text-xs">{opt.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </td>
                  <td className="text-center px-1 py-2 align-top">
                    <div className="text-[10px] leading-relaxed space-y-0.5 text-muted-foreground">
                      {hourly && netHours != null ? (
                        <div className="text-info font-semibold" data-testid={`net-hours-${row.EmpID}`}>{netHours.toFixed(2)} س</div>
                      ) : null}
                      {row.LateMinutes > 0 ? (
                        <div className="text-warning">تأخير {row.LateMinutes}د</div>
                      ) : null}
                      {row.EarlyLeaveMinutes > 0 ? (
                        <div className="text-warning">مبكر {row.EarlyLeaveMinutes}د</div>
                      ) : null}
                      {hourly && breakMins > 0 ? (
                        <div className="text-warning">مستقطع {formatBreakMinutesLabel(breakMins)}</div>
                      ) : null}
                      {hourly && breakTimeMins > 0 ? (
                        <div className="text-success">بريك {formatBreakMinutesLabel(breakTimeMins)}</div>
                      ) : null}
                      {!hourly && row.LateMinutes <= 0 && row.EarlyLeaveMinutes <= 0 ? (
                        <span className="text-muted-foreground">—</span>
                      ) : null}
                      {hourly && netHours == null && breakMins <= 0 && breakTimeMins <= 0 && row.LateMinutes <= 0 && row.EarlyLeaveMinutes <= 0 ? (
                        <span className="text-muted-foreground">—</span>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-1 py-2 align-top">
                    <Input value={row.Notes || ''} onChange={(e) => updateRow(row.EmpID, rowBranchId, 'Notes', e.target.value)}
                      placeholder="…" className="bg-muted border-border text-foreground placeholder:text-muted-foreground h-8 text-[11px] w-full min-w-0" />
                  </td>
                  <td className={`px-1 py-2 align-top sticky left-0 z-10 ${isDirty ? 'bg-warning-soft' : 'bg-card'}`}>
                    <div className="flex items-center gap-0.5 justify-center flex-wrap">
                      <Button size="sm" variant="ghost" onClick={() => autoFillDefaultTimes(row.EmpID, rowBranchId)}
                        title="املأ بالوقت الافتراضي (D)"
                        data-testid={`attendance-fill-default-${row.EmpID}`}
                        disabled={!row.DefaultCheckInTime && !row.DefaultCheckOutTime}
                        className={`h-7 w-7 p-0 ${(row.DefaultCheckInTime || row.DefaultCheckOutTime) ? 'text-info hover:bg-info/20' : 'text-muted-foreground cursor-not-allowed'}`}>
                        <span className="text-xs font-bold">D</span>
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => fillNowTimes(row.EmpID, rowBranchId)}
                        title="الآن — الوقت الحالي (N)"
                        data-testid={`attendance-fill-now-${row.EmpID}`}
                        disabled={!!row.CheckInTime && !!row.CheckOutTime}
                        className={`h-7 w-7 p-0 ${(!row.CheckInTime || !row.CheckOutTime) ? 'text-brand hover:bg-brand/20' : 'text-muted-foreground cursor-not-allowed'}`}>
                        <span className="text-xs font-bold">N</span>
                      </Button>
                      {hourly && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setBreaksEmpId(row.EmpID);
                            setBreaksBranchId(rowBranchId);
                          }}
                          title="وقت مستقطع"
                          data-testid={`attendance-breaks-${row.EmpID}`}
                          className={`h-7 w-7 p-0 ${breakMins > 0 ? 'text-warning hover:bg-warning/20' : 'text-muted-foreground hover:bg-surface-muted'}`}
                        >
                          <PauseCircle className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {hourly && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setBreakTimesEmpId(row.EmpID);
                            setBreakTimesBranchId(rowBranchId);
                          }}
                          title="وقت البريك"
                          data-testid={`attendance-break-times-${row.EmpID}`}
                          className={`h-7 w-7 p-0 ${breakTimeMins > 0 ? 'text-success hover:bg-success/20' : 'text-muted-foreground hover:bg-surface-muted'}`}
                        >
                          <Coffee className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => void saveSingle(row.EmpID, rowBranchId)} disabled={isSaving || !isDirty || switchingBranch} title="حفظ"
                        data-testid={`attendance-save-${row.EmpID}`}
                        className={`h-7 w-7 p-0 ${isDirty ? 'text-warning hover:bg-warning/20' : 'text-muted-foreground'}`}>
                        {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setTransferEmpId(row.EmpID);
                          setTransferOpen(true);
                        }}
                        title="نقل اليوم لفرع آخر"
                        data-testid={`attendance-transfer-${row.EmpID}`}
                        className="h-7 w-7 p-0 text-warning hover:bg-warning/20 hover:text-warning"
                      >
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                      </Button>
                      {row.transfer?.isTransferredToday && row.transfer.transferId ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void cancelTransfer(row)}
                          disabled={isCancellingTransfer || switchingBranch}
                          title="إلغاء النقل"
                          data-testid={`attendance-cancel-transfer-${row.EmpID}`}
                          className="h-7 w-7 p-0 text-destructive hover:bg-destructive/20 hover:text-destructive"
                        >
                          {isCancellingTransfer ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <UserX className="w-3.5 h-3.5" />
                          )}
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {attendance.length > 0 && (
        <div className="flex items-center justify-between">
          <div className="text-xs text-muted-foreground">
            {dirty.size > 0 && <span className="text-warning font-medium">{dirty.size} تعديل غير محفوظ</span>}
          </div>
          <Button onClick={saveAll} disabled={savingAll}
            className="h-11 px-8 bg-primary hover:bg-primary-hover text-primary-foreground font-bold rounded-xl shadow-lg">
            {savingAll
              ? <><Loader2 className="w-5 h-5 animate-spin ml-2" />جاري الحفظ...</>
              : <><Save className="w-5 h-5 ml-2" />حفظ الكل</>}
          </Button>
        </div>
      )}

      {managerWorkspace && (
        <ManagerDailyClose
          key={date}
          onBusyChange={setManagerClosing}
          onAttemptFinished={() => setClosingHistoryRevision(value => value + 1)}
          workDate={date}
          blocked={loadedSelection !== `${date}|${employeeScope}` || loading || Boolean(error) || dirty.size > 0 || savingAll || savingKey !== null || switchingBranch}
          onClosed={() => fetchAttendance(date, employeeScope, { preserveFeedback: true })}
        />
      )}

      <Dialog open={freelanceOpen} onOpenChange={setFreelanceOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle>إضافة فري لانس للحضور</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="relative">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                value={freelanceQuery}
                onChange={(e) => setFreelanceQuery(e.target.value)}
                placeholder="بحث بالاسم..."
                className="pr-9 bg-muted border-border text-foreground"
              />
            </div>
            <div className="max-h-48 overflow-y-auto space-y-1 border border-border rounded-lg p-2">
              {freelanceLoading ? (
                <div className="text-center py-4 text-muted-foreground text-sm">
                  <Loader2 className="w-5 h-5 animate-spin mx-auto" />
                </div>
              ) : freelanceList.length === 0 ? (
                <p className="text-center text-muted-foreground text-sm py-4">لا يوجد فري لانس متاح</p>
              ) : freelanceList.map((f) => (
                <button
                  key={f.EmpID}
                  type="button"
                  onClick={() => {
                    setSelectedFreelancer(f);
                    setFreelanceCheckIn(f.DefaultCheckInTime || getCurrentTime());
                    setFreelanceAmConfirmed(false);
                  }}
                  className={`w-full text-right px-3 py-2 rounded-lg text-sm transition-colors ${
                    selectedFreelancer?.EmpID === f.EmpID
                      ? 'bg-info-soft text-info border border-info/30'
                      : 'hover:bg-surface-muted text-foreground'
                  }`}
                >
                  {f.EmpName}
                </button>
              ))}
            </div>
            {selectedFreelancer && (
              <div className="space-y-2">
                <label className="text-xs text-muted-foreground">وقت الحضور</label>
                <Input
                  type="time"
                  value={freelanceCheckIn}
                  onChange={(e) => {
                    setFreelanceCheckIn(e.target.value);
                    setFreelanceAmConfirmed(false);
                  }}
                  aria-invalid={freelancePeriodWarned}
                  className={`bg-muted text-foreground ${
                    freelancePeriodWarned
                      ? 'border-warning/30 ring-1 ring-warning/40'
                      : 'border-border'
                  }`}
                />
                {freelancePeriodWarned && freelancePeriodChk && (
                  <div className="rounded-lg border border-warning/40 bg-warning-soft p-2 text-xs text-warning">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>ميعاده الافتراضي مساءً ({formatClockAr(freelancePeriodChk.reference)})</span>
                    </div>
                    <p className="mt-0.5 text-warning">
                      اخترت صباحًا ({formatClockAr(freelancePeriodChk.checkIn)}) — متأكد؟
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      {freelancePeriodChk.suggested && (
                        <button
                          type="button"
                          onClick={() => {
                            setFreelanceCheckIn(freelancePeriodChk.suggested!);
                            setFreelanceAmConfirmed(false);
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-warning px-2 py-1 font-bold text-warning-foreground hover:bg-warning/90"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          صحّح لـ {formatClockAr(freelancePeriodChk.suggested)}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setFreelanceAmConfirmed(true)}
                        className="inline-flex items-center gap-1 rounded-md border border-warning/40 px-2 py-1 text-warning hover:bg-warning/20"
                      >
                        <Sunrise className="w-3.5 h-3.5" />
                        صباحًا فعلاً
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            <Button
              onClick={saveFreelanceAttendance}
              disabled={!selectedFreelancer || freelanceSaving}
              className="w-full bg-info hover:bg-info/85 text-info-foreground"
            >
              {freelanceSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'تسجيل الحضور'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={dayOffWorkOpen} onOpenChange={setDayOffWorkOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle>إضافة موظف أجازته اليوم</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground -mt-2">
            موظفو الفرع اللي أجازتهم النهارده — اختَر من نزل يشتغل يوم إجازته عشان يتسجّل حاضر ويظهر في القائمة.
          </p>
          <div className="space-y-4">
            <div className="relative">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                value={dayOffWorkQuery}
                onChange={(e) => setDayOffWorkQuery(e.target.value)}
                placeholder="بحث بالاسم..."
                className="pr-9 bg-muted border-border text-foreground"
              />
            </div>
            <div className="max-h-56 overflow-y-auto space-y-1 border border-border rounded-lg p-2">
              {dayOffWorkLoading ? (
                <div className="text-center py-4 text-muted-foreground text-sm">
                  <Loader2 className="w-5 h-5 animate-spin mx-auto" />
                </div>
              ) : dayOffWorkList.length === 0 ? (
                <p className="text-center text-muted-foreground text-sm py-4">
                  لا يوجد موظفون في إجازة لهذا اليوم
                </p>
              ) : (
                dayOffWorkList.map((emp) => (
                  <button
                    key={emp.EmpID}
                    type="button"
                    onClick={() => setSelectedDayOffEmp(emp)}
                    className={`w-full text-right px-3 py-2 rounded-lg text-sm transition-colors ${
                      selectedDayOffEmp?.EmpID === emp.EmpID
                        ? 'bg-brand-soft text-brand border border-brand/30'
                        : 'hover:bg-surface-muted text-foreground'
                    }`}
                  >
                    <span className="font-medium">{emp.EmpName}</span>
                    <span className="block text-[11px] text-muted-foreground mt-0.5">
                      {emp.DayOffReason}
                    </span>
                  </button>
                ))
              )}
            </div>
            <Button
              onClick={saveDayOffWorkAttendance}
              disabled={!selectedDayOffEmp || dayOffWorkSaving}
              className="w-full bg-brand hover:bg-brand/85 text-brand-foreground"
            >
              {dayOffWorkSaving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                'تسجيل حضور (يوم إجازة)'
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {breaksEmpId != null && (() => {
        const breakRow = attendance.find((r) =>
          sameAttendanceRow(r, breaksEmpId, breaksBranchId),
        );
        if (!breakRow) return null;
        return (
          <AttendanceBreaksDialog
            open
            mode="interrupt"
            onOpenChange={(open) => {
              if (!open) {
                setBreaksEmpId(null);
                setBreaksBranchId(null);
              }
            }}
            empName={breakRow.EmpName}
            checkInTime={breakRow.CheckInTime}
            checkOutTime={breakRow.CheckOutTime}
            breaks={rowBreaks(breakRow)}
            onChange={(next) => updateBreaks(breaksEmpId, breaksBranchId, next)}
          />
        );
      })()}

      {breakTimesEmpId != null && (() => {
        const breakRow = attendance.find((r) =>
          sameAttendanceRow(r, breakTimesEmpId, breakTimesBranchId),
        );
        if (!breakRow) return null;
        return (
          <AttendanceBreaksDialog
            open
            mode="rest"
            onOpenChange={(open) => {
              if (!open) {
                setBreakTimesEmpId(null);
                setBreakTimesBranchId(null);
              }
            }}
            empName={breakRow.EmpName}
            checkInTime={breakRow.CheckInTime}
            checkOutTime={breakRow.CheckOutTime}
            breaks={rowBreakTimes(breakRow)}
            onChange={(next) => updateBreakTimes(breakTimesEmpId, breakTimesBranchId, next)}
          />
        );
      })()}

      <TemporaryBranchTransferModal
        open={transferOpen}
        onClose={() => {
          setTransferOpen(false);
          setTransferEmpId(null);
        }}
        workDate={date}
        initialEmpId={transferEmpId}
        onTransferred={async () => {
          setTransferOpen(false);
          setTransferEmpId(null);
          await fetchAttendance(date, employeeScope, { preserveFeedback: true });
          setSuccessMsg('تم النقل — تم تحديث فرع اليوم في القائمة');
          setTimeout(() => setSuccessMsg(''), 4000);
        }}
      />
    </fieldset>
  );
}
