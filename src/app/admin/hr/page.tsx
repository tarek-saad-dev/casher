'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import {
  Users, Plus, CheckCircle2, AlertCircle,
  Loader2, UserPlus, Link2, Scissors, X, Zap, Clock, UserX, UserCheck,
  Banknote, CalendarCheck, Wallet, UsersRound, BookOpen, Scale, MessageCircle, Pencil, Target,
  FileSpreadsheet, CalendarRange, MoreHorizontal, ClipboardList, Trash2,
} from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { parseTimeToMinutes } from '@/lib/timeUtils';
import KpiCard from '@/components/shared/KpiCard';
import EmployeeHrFormModal from '@/components/hr/EmployeeHrFormModal';
import BarberPublicProfileDialog from '@/components/hr/BarberPublicProfileDialog';
import EmployeeTargetSettingsModal from '@/components/hr/EmployeeTargetSettingsModal';
import {
  labelDayOffPolicy,
  labelEmploymentType,
  labelPayrollMethod,
  type HrEmployeeListRow,
} from '@/components/hr/employee-hr-form-utils';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { JobType } from '@/lib/types';
import { cn } from '@/lib/utils';
import Link from 'next/link';

function TabLoader() {
  return (
    <div className="flex items-center justify-center py-16 text-muted-foreground/70">
      <Loader2 className="w-5 h-5 animate-spin ml-2" />
      <span className="text-sm">جاري التحميل...</span>
    </div>
  );
}

const AttendancePanel        = dynamic(() => import('@/components/hr/AttendancePanel'),                              { ssr: false, loading: () => <TabLoader /> });
const DailyPayrollPanel      = dynamic(() => import('@/components/hr/DailyPayrollPanel'),                            { ssr: false, loading: () => <TabLoader /> });
const EmployeeMonthlyReportPanel = dynamic(() => import('@/components/hr/EmployeeMonthlyReportPanel'),               { ssr: false, loading: () => <TabLoader /> });
const EmployeeMonthlySheetPanel = dynamic(() => import('@/components/hr/EmployeeMonthlySheetPanel'),                 { ssr: false, loading: () => <TabLoader /> });
const EmployeeAdvancesSection = dynamic(() => import('@/components/reports/expenses/EmployeeAdvancesSection'),       { ssr: false, loading: () => <TabLoader /> });
const EmployeePortalAccountsPanel = dynamic(() => import('@/components/hr/EmployeePortalAccountsPanel'), { ssr: false, loading: () => <TabLoader /> });
const EmployeeLedgerPanel     = dynamic(() => import('@/components/hr/EmployeeLedgerPanel'),                        { ssr: false, loading: () => <TabLoader /> });
const EmployeeLedgerReconciliationPanel = dynamic(
  () => import('@/components/hr/EmployeeLedgerReconciliationPanel'),
  { ssr: false, loading: () => <TabLoader /> },
);
const PayrollGapReviewPanel = dynamic(
  () => import('@/components/hr/PayrollGapReviewPanel'),
  { ssr: false, loading: () => <TabLoader /> },
);
const LateDeductionPanel = dynamic(
  () => import('@/components/hr/LateDeductionPanel'),
  { ssr: false, loading: () => <TabLoader /> },
);

/* ─── types ─────────────────────────────────────────── */
interface Employee extends HrEmployeeListRow {
  BaseSalary: number | null;
  TargetCommissionPercent: number | null;
  TargetMinSales: number | null;
  WorkScheduleNotes: string | null;
  HourlyRate: number | null;
  AdvanceExpINID: number | null;
  AdvanceCatName: string | null;
  RevenueExpINID: number | null;
  RevenueCatName: string | null;
  Job: JobType | string | null;
  SalaryType?: string | null;
  PayrollScope?: 'global' | 'branch_monthly';
  hasTargetPlan?: boolean;
  targetEnabled?: boolean | null;
  targetTierCount?: number | null;
  targetFirstDailyStart?: number | null;
  targetFirstRatePercent?: number | null;
  targetEffectiveFrom?: string | null;
}

function formatTargetBadge(emp: Employee): { label: string; tone: 'muted' | 'warn' | 'ok' } {
  if (!emp.hasTargetPlan || emp.targetEnabled == null) {
    return { label: 'لا يوجد تارجت', tone: 'muted' };
  }
  if (!emp.targetEnabled) {
    return { label: 'التارجت متوقف', tone: 'warn' };
  }
  const start = emp.targetFirstDailyStart;
  const rate = emp.targetFirstRatePercent;
  const tierCount = emp.targetTierCount ?? 0;
  if (start != null && rate != null) {
    const startTxt = new Intl.NumberFormat('ar-EG-u-nu-latn', { maximumFractionDigits: 2 }).format(start);
    const rateTxt = new Intl.NumberFormat('ar-EG-u-nu-latn', { maximumFractionDigits: 2 }).format(rate);
    if (tierCount > 1) {
      return {
        label: `يبدأ من ${startTxt} شهريًا • ${rateTxt}% · ${tierCount} شرائح`,
        tone: 'ok',
      };
    }
    return { label: `يبدأ من ${startTxt} شهريًا • ${rateTxt}%`, tone: 'ok' };
  }
  if (tierCount > 1) return { label: `${tierCount} شرائح`, tone: 'ok' };
  return { label: 'التارجت مفعّل', tone: 'ok' };
}

/* ─── main tabs ──────────────────────────────────────── */

const MAIN_TABS = [
  { id: 'employees',        label: 'الموظفون',          icon: UsersRound },
  { id: 'employee-portal', label: 'حسابات الموظفين', icon: Users },
  { id: 'attendance',      label: 'متابعة الحضور',     icon: CalendarCheck },
  { id: 'daily-payroll',   label: 'يوميات الموظفين',   icon: Banknote },
  { id: 'payroll-gap-review', label: 'مراجعة اليوميات', icon: ClipboardList },
  { id: 'monthly-report',  label: 'التقرير الشهري',    icon: FileSpreadsheet },
  { id: 'employee-monthly-sheet', label: 'تقرير الموظف الشهري', icon: CalendarRange },
  { id: 'emp-advances',    label: 'سلف الموظفين',     icon: Wallet },
  { id: 'employee-ledger', label: 'دفتر الموظفين',    icon: BookOpen },
  { id: 'employee-ledger-reconciliation', label: 'مراجعة الدفتر', icon: Scale },
  { id: 'late-deduction', label: 'خصم التأخير', icon: Clock },
] as const;
type MainTabId = typeof MAIN_TABS[number]['id'];

// Legacy query-param values → employees (single source of truth for HR profile edits)
const LEGACY_TAB_ALIASES: Record<string, MainTabId> = {
  payroll: 'employees',
  salaries: 'employees',
  settings: 'employees',
  'employee-settings': 'employees',
  'emplyee-ledger': 'employee-ledger',
};

/* ══════════════════════════════════════════════════════ */
export default function HRPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [mainTab, setMainTab] = useState<MainTabId>(() => {
    const t = searchParams.get('tab');
    const resolved = t ? LEGACY_TAB_ALIASES[t] || (MAIN_TABS.find(tab => tab.id === t)?.id) : undefined;
    return resolved ?? 'employees';
  });
  const [mounted, setMounted] = useState(false);

  useEffect(() => { setMounted(true); }, []);

  useEffect(() => {
    const t = searchParams.get('tab');
    const resolved = t ? LEGACY_TAB_ALIASES[t] || (MAIN_TABS.find(tab => tab.id === t)?.id) : undefined;
    if (resolved && resolved !== mainTab) setMainTab(resolved);
  }, [searchParams, mainTab]);

  const handleTabChange = useCallback((id: MainTabId) => {
    setMainTab(id);
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', id);
    router.replace(`/admin/hr?${params.toString()}`, { scroll: false });
  }, [router, searchParams]);

  if (!mounted) {
    return (
      <div className="w-full min-w-0 md:p-3 max-w-7xl mx-auto" dir="rtl">
        <PageHeader
          title="إدارة الموارد البشرية"
          description="إدارة الموظفين، الرواتب، الحضور، والسلف في مكان واحد"
        />
        <div className="flex items-center justify-center py-24 text-muted-foreground/70">
          <Loader2 className="w-6 h-6 animate-spin ml-2" />
          <span className="text-sm">جاري التحميل...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 md:p-3 max-w-7xl mx-auto space-y-0" dir="rtl">
      {/* ── Page Header ── */}
      <PageHeader
        title="إدارة الموارد البشرية"
        description="إدارة الموظفين، الرواتب، الحضور، والسلف في مكان واحد"
      />

      {/* ── Main Tab Switcher ── */}
      <div className="flex w-full min-w-0 overflow-x-auto overscroll-x-contain gap-1 rounded-xl border border-border bg-card p-1 mb-4 md:mb-6 md:flex-wrap">
        {MAIN_TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => handleTabChange(id)}
            aria-pressed={mainTab === id}
            className={`flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap px-3 md:px-4 py-2.5 rounded-lg text-sm font-medium transition-all ${
              mainTab === id
                ? 'bg-primary/20 text-primary border border-primary/30'
                : 'text-muted-foreground hover:text-foreground hover:bg-surface-muted/60'
            }`}
          >
            <Icon className="w-4 h-4" />
            {label}
          </button>
        ))}
      </div>

      {/* ── Tab Panels ── */}
      {mainTab === 'employees'        && <EmployeesPanel />}
      {mainTab === 'employee-portal' && <EmployeePortalAccountsPanel />}
      {mainTab === 'attendance'         && <AttendancePanel />}
      {mainTab === 'daily-payroll'    && <DailyPayrollPanel />}
      {mainTab === 'payroll-gap-review' && <PayrollGapReviewPanel />}
      {mainTab === 'monthly-report'   && <EmployeeMonthlyReportPanel />}
      {mainTab === 'employee-monthly-sheet' && <EmployeeMonthlySheetPanel />}
      {mainTab === 'emp-advances'     && <AdvancesReportPanel />}
      {mainTab === 'employee-ledger'  && <EmployeeLedgerPanel />}
      {mainTab === 'employee-ledger-reconciliation' && <EmployeeLedgerReconciliationPanel />}
      {mainTab === 'late-deduction' && <LateDeductionPanel />}
    </div>
  );
}

/* ══════════════════════════════════════════════════════
   PANEL 1 — Employees
   ══════════════════════════════════════════════════════ */
function EmployeesPanel() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading,   setLoading]   = useState(true);
  const [error,     setError]     = useState('');
  const [jobTypeFilter, setJobTypeFilter] = useState<string>('');

  const [hrFormOpen, setHrFormOpen] = useState(false);
  const [hrFormMode, setHrFormMode] = useState<'create' | 'edit'>('create');
  const [hrFormEmployee, setHrFormEmployee] = useState<Employee | null>(null);
  const [publicProfileEmployee, setPublicProfileEmployee] = useState<Employee | null>(null);
  const [successMessage, setSuccessMessage] = useState('');
  const [lastAdded, setLastAdded] = useState<Employee | null>(null);

  const [financeModalOpen, setFinanceModalOpen] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(null);
  const [advanceCategories, setAdvanceCategories] = useState<any[]>([]);
  const [revenueCategories, setRevenueCategories] = useState<any[]>([]);
  const [selectedAdvance, setSelectedAdvance] = useState<string>('');
  const [selectedRevenue, setSelectedRevenue] = useState<string>('');
  const [financeSaving, setFinanceSaving] = useState(false);
  const [financeError, setFinanceError] = useState('');

  const [autoMapping, setAutoMapping] = useState(false);
  const [autoMappingResult, setAutoMappingResult] = useState<any>(null);
  const [showAutoMappingModal, setShowAutoMappingModal] = useState(false);

  const [workHoursModalOpen, setWorkHoursModalOpen] = useState(false);
  const [selectedWorkHoursEmployee, setSelectedWorkHoursEmployee] = useState<Employee | null>(null);
  const [workHoursSaving, setWorkHoursSaving] = useState(false);
  const [workHoursError, setWorkHoursError] = useState('');
  const [workHoursSuccess, setWorkHoursSuccess] = useState('');
  const [checkInTime, setCheckInTime] = useState('');
  const [checkOutTime, setCheckOutTime] = useState('');
  const [workNotes, setWorkNotes] = useState('');

  const [inactiveModalOpen, setInactiveModalOpen] = useState(false);
  const [inactiveEmployees, setInactiveEmployees] = useState<Employee[]>([]);
  const [loadingInactive, setLoadingInactive] = useState(false);
  const [activatingId, setActivatingId] = useState<number | null>(null);
  const [deactivatingId, setDeactivatingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [selectedInactiveIds, setSelectedInactiveIds] = useState<number[]>([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [statusTab, setStatusTab] = useState<'inactive' | 'active'>('inactive');
  const [savingWhatsAppId, setSavingWhatsAppId] = useState<number | null>(null);
  const [whatsappDrafts, setWhatsappDrafts] = useState<Record<number, string>>({});
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description?: string;
    confirmLabel?: string;
    destructive?: boolean;
    reasonLabel?: string;
    onCancel?: () => void;
    run: (reason: string) => void | Promise<void>;
  } | null>(null);
  const [confirmingAction, setConfirmingAction] = useState(false);
  const [targetModalOpen, setTargetModalOpen] = useState(false);
  const [targetEmployee, setTargetEmployee] = useState<Employee | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res  = await fetch('/api/employees');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'خطأ في التحميل');
      setEmployees(Array.isArray(data) ? data : []);
    } catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const filteredEmployees = employees.filter(emp => {
    if (!jobTypeFilter || jobTypeFilter === 'all') return true;
    return emp.Job === jobTypeFilter;
  });

  const saveEmployeeWhatsApp = (empId: number) => {
    const draft = whatsappDrafts[empId];
    const employee = employees.find((e) => e.EmpID === empId);
    const current = employee?.WhatsApp ?? employee?.Mobile ?? '';
    if (draft === undefined || draft.trim() === String(current).trim()) return;
    setPendingConfirm({
      title: `تغيير رقم واتساب الموظف من "${current || '—'}" إلى "${draft.trim() || '—'}"?`,
      onCancel: () => {
        setWhatsappDrafts((prev) => { const next = { ...prev }; delete next[empId]; return next; });
      },
      run: async () => {
    setSavingWhatsAppId(empId);
    try {
      const res = await fetch(`/api/employees/${empId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ whatsApp: draft.trim() || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل حفظ رقم الواتساب');
      setEmployees((prev) =>
        prev.map((emp) =>
          emp.EmpID === empId ? { ...emp, WhatsApp: (data.WhatsApp ?? draft.trim()) || null } : emp,
        ),
      );
      setWhatsappDrafts((prev) => {
        const next = { ...prev };
        delete next[empId];
        return next;
      });
    } catch (e: unknown) {
      console.error('Failed to save employee WhatsApp:', e instanceof Error ? e.message : e);
    } finally {
      setSavingWhatsAppId(null);
    }
      },
    });
  };

  const loadFinanceCategories = useCallback(async () => {
    try {
      const [advRes, revRes] = await Promise.all([
        fetch('/api/finance/categories?type=مصروفات'),
        fetch('/api/finance/categories?type=ايرادات')
      ]);
      const advData = await advRes.json();
      const revData = await revRes.json();
      if (advRes.ok) setAdvanceCategories(Array.isArray(advData) ? advData : []);
      if (revRes.ok) setRevenueCategories(Array.isArray(revData) ? revData : []);
    } catch (e: any) { console.error('Failed to load finance categories:', e.message); }
  }, []);

  const openFinanceModal = async (employee: Employee) => {
    setSelectedEmployee(employee);
    setSelectedAdvance(employee.AdvanceExpINID?.toString() || '');
    setSelectedRevenue(employee.RevenueExpINID?.toString() || '');
    setFinanceError('');
    await loadFinanceCategories();
    setFinanceModalOpen(true);
  };

  const closeFinanceModal = () => {
    setFinanceModalOpen(false); setSelectedEmployee(null);
    setSelectedAdvance(''); setSelectedRevenue(''); setFinanceError('');
  };

  const saveFinanceMapping = async () => {
    if (!selectedEmployee) return;
    setFinanceSaving(true); setFinanceError('');
    try {
      const payload: any = {};
      if (selectedAdvance) payload.advanceExpINID = parseInt(selectedAdvance);
      if (selectedRevenue) payload.revenueExpINID = parseInt(selectedRevenue);
      const res = await fetch(`/api/admin/employees/${selectedEmployee.EmpID}/finance-map`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'خطأ في تحديث الربط المالي');
      await load(); closeFinanceModal();
    } catch (e: any) { setFinanceError(e.message); }
    finally { setFinanceSaving(false); }
  };

  const deleteFinanceMapping = async (type: 'advance' | 'revenue') => {
    if (!selectedEmployee) return;
    try {
      const res = await fetch(`/api/admin/employees/${selectedEmployee.EmpID}/finance-map`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'خطأ في حذف الربط المالي');
      if (type === 'advance') setSelectedAdvance('');
      if (type === 'revenue') setSelectedRevenue('');
      await load();
    } catch (e: any) { setFinanceError(e.message); }
  };

  const openWorkHoursModal = (employee: Employee) => {
    setSelectedWorkHoursEmployee(employee);
    setCheckInTime(employee.DefaultCheckInTime || '');
    setCheckOutTime(employee.DefaultCheckOutTime || '');
    setWorkNotes(employee.WorkScheduleNotes || '');
    setWorkHoursError(''); setWorkHoursSuccess('');
    setWorkHoursModalOpen(true);
  };

  const loadInactiveEmployees = async () => {
    setLoadingInactive(true);
    try {
      const res = await fetch('/api/employees?inactive=true');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'خطأ في التحميل');
      setInactiveEmployees(Array.isArray(data) ? data : []);
    } catch (e: any) { console.error('Failed to load inactive employees:', e.message); }
    finally { setLoadingInactive(false); }
  };

  const openInactiveModal = async () => {
    setDeleteError('');
    setSelectedInactiveIds([]);
    setInactiveModalOpen(true);
    await loadInactiveEmployees();
  };

  const activateEmployee = async (empId: number) => {
    setActivatingId(empId);
    try {
      const res = await fetch(`/api/admin/employees/${empId}/activate`, { method: 'PATCH' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'خطأ في تفعيل الموظف');
      await load(); await loadInactiveEmployees();
    } catch (e: any) { console.error('Failed to activate employee:', e.message); }
    finally { setActivatingId(null); }
  };

  const deactivateEmployee = async (empId: number) => {
    setDeactivatingId(empId);
    try {
      const res = await fetch(`/api/admin/employees/${empId}/deactivate`, { method: 'PATCH' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'خطأ في إيقاف الموظف');
      await load(); await loadInactiveEmployees();
    } catch (e: any) { console.error('Failed to deactivate employee:', e.message); }
    finally { setDeactivatingId(null); }
  };

  const hardDeleteEmployee = (employee: Employee) => {
    setPendingConfirm({
      title: `إزالة "${employee.EmpName}" نهائيًا من الإدارة؟`,
      description: 'إذا لم يكن له تاريخ مرتبط سيتم حذفه فعليًا. وإذا كان له فواتير أو حضور أو رواتب فسيتم أرشفته وإخفاؤه من واجهات إدارة الموظفين مع الاحتفاظ بالسجلات القديمة.',
      confirmLabel: 'إزالة',
      destructive: true,
      run: async () => {
    setDeletingId(employee.EmpID);
    setDeleteError('');
    try {
      const res = await fetch(`/api/employees/${employee.EmpID}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر حذف الموظف نهائيًا');
      setInactiveEmployees((prev) => prev.filter((emp) => emp.EmpID !== employee.EmpID));
      await load();
    } catch (e: any) {
      setDeleteError(e.message || 'تعذر حذف الموظف نهائيًا');
    } finally {
      setDeletingId(null);
    }
      },
    });
  };

  const toggleInactiveSelection = (empId: number) => {
    setSelectedInactiveIds((prev) =>
      prev.includes(empId) ? prev.filter((id) => id !== empId) : [...prev, empId],
    );
  };

  const toggleSelectAllInactive = () => {
    setSelectedInactiveIds((prev) =>
      prev.length === inactiveEmployees.length ? [] : inactiveEmployees.map((emp) => emp.EmpID),
    );
  };

  const bulkDeleteInactiveEmployees = () => {
    if (selectedInactiveIds.length === 0) return;

    setPendingConfirm({
      title: `إزالة ${selectedInactiveIds.length} موظف/موظفين من الإدارة؟`,
      description: 'من يمكن حذفه سيتم حذفه نهائيًا، ومن لديه سجلات تاريخية سيتم أرشفته وإخفاؤه مع الاحتفاظ بتاريخه.',
      confirmLabel: 'إزالة',
      destructive: true,
      run: async () => {
    setBulkDeleting(true);
    setDeleteError('');
    const succeeded: number[] = [];
    const failed: string[] = [];

    try {
      for (const empId of selectedInactiveIds) {
        const employee = inactiveEmployees.find((emp) => emp.EmpID === empId);
        try {
          const res = await fetch(`/api/employees/${empId}`, { method: 'DELETE' });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'تعذر الحذف');
          succeeded.push(empId);
        } catch (err: any) {
          failed.push(`${employee?.EmpName || `#${empId}`}: ${err.message || 'تعذر الحذف'}`);
        }
      }

      if (succeeded.length > 0) {
        setInactiveEmployees((prev) => prev.filter((emp) => !succeeded.includes(emp.EmpID)));
        setSelectedInactiveIds((prev) => prev.filter((id) => !succeeded.includes(id)));
        await load();
      }

      if (failed.length > 0) {
        setDeleteError(`تمت إزالة ${succeeded.length}، وتعذر إزالة ${failed.length}: ${failed.join(' • ')}`);
      }
    } finally {
      setBulkDeleting(false);
    }
      },
    });
  };

  const handleWorkHoursSave = async () => {
    if (!selectedWorkHoursEmployee) return;
    if ((checkInTime && !checkOutTime) || (!checkInTime && checkOutTime)) {
      setWorkHoursError('يجب تحديد وقت البدء والانتهاء معاً'); return;
    }
    setWorkHoursSaving(true); setWorkHoursError(''); setWorkHoursSuccess('');
    try {
      const response = await fetch(`/api/admin/employees/${selectedWorkHoursEmployee.EmpID}/work-hours`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          DefaultCheckInTime: checkInTime || null,
          DefaultCheckOutTime: checkOutTime || null,
          WorkScheduleNotes: workNotes || null,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'فشل حفظ مواعيد العمل');
      setEmployees(prev => prev.map(emp =>
        emp.EmpID === selectedWorkHoursEmployee.EmpID ? { ...emp, ...data.employee } : emp
      ));
      setWorkHoursSuccess('تم حفظ مواعيد العمل بنجاح');
      setTimeout(() => { setWorkHoursModalOpen(false); setWorkHoursSuccess(''); }, 1500);
    } catch (error: any) { setWorkHoursError(error.message); }
    finally { setWorkHoursSaving(false); }
  };

  const previewAutoMapping = async () => {
    try {
      const res = await fetch('/api/admin/employees/auto-revenue-map');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'خطأ في جلب المعاينة');
      setAutoMappingResult(data); setShowAutoMappingModal(true);
    } catch (e: any) { console.error('Preview auto mapping error:', e.message); }
  };

  const executeAutoMapping = async () => {
    setAutoMapping(true);
    try {
      const res = await fetch('/api/admin/employees/auto-revenue-map', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'خطأ في الربط التلقائي');
      setAutoMappingResult(data); await load();
    } catch (e: any) { console.error('Auto mapping error:', e.message); }
    finally { setAutoMapping(false); }
  };

  const openCreateModal = () => {
    setHrFormMode('create');
    setHrFormEmployee(null);
    setHrFormOpen(true);
  };

  const openEditModal = (employee: Employee) => {
    setHrFormMode('edit');
    setHrFormEmployee(employee);
    setHrFormOpen(true);
  };

  const handleHrSaved = async (message: string) => {
    setSuccessMessage(message);
    setLastAdded(null);
    await load();
    window.setTimeout(() => setSuccessMessage(''), 5000);
  };

  const total        = employees.length;
  const active       = employees.filter(e => e.isActive).length;
  const advanceMapped  = employees.filter(e => e.AdvanceExpINID !== null).length;
  const revenueMapped  = employees.filter(e => e.RevenueExpINID !== null).length;
  const fullyMapped  = employees.filter(e => e.AdvanceExpINID !== null && e.RevenueExpINID !== null).length;

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={!!pendingConfirm}
        title={pendingConfirm?.title ?? ''}
        description={pendingConfirm?.description}
        confirmLabel={pendingConfirm?.confirmLabel}
        destructive={pendingConfirm?.destructive}
        reasonLabel={pendingConfirm?.reasonLabel}
        confirming={confirmingAction}
        onCancel={() => { pendingConfirm?.onCancel?.(); setPendingConfirm(null); }}
        onConfirm={(reason) => {
          if (!pendingConfirm || confirmingAction) return;
          const action = pendingConfirm;
          setConfirmingAction(true);
          void (async () => {
            try { await action.run(reason); }
            finally {
              setConfirmingAction(false);
              setPendingConfirm((cur) => (cur === action ? null : cur));
            }
          })();
        }}
      />
      {/* ── Action Bar ── */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <UsersRound className="w-4 h-4 text-primary" />
          <span>إدارة بيانات وملفات الموظفين</span>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Button variant="outline" className="min-h-11 gap-2 border-border hover:bg-surface-muted" onClick={openInactiveModal}>
            <UserX className="w-4 h-4" />
            غير النشطين
          </Button>
          {revenueMapped < total && (
            <Button className="min-h-11 gap-2 bg-info hover:bg-info/90" onClick={previewAutoMapping} disabled={autoMapping}>
              {autoMapping ? <><Loader2 className="w-4 h-4 animate-spin" /> جاري الربط...</> : <><Zap className="w-4 h-4" /> ربط تلقائي</>}
            </Button>
          )}
          <Button data-drvo-tour="hr-new" className="min-h-11 gap-2 bg-primary hover:bg-primary/90" onClick={openCreateModal}>
            <Plus className="w-4 h-4" />
            موظف جديد
          </Button>
        </div>
      </div>

      {/* ── KPI Strip ── */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard title="إجمالي الموظفين" value={total}        icon={<Users        className="w-5 h-5" />} variant="default" />
        <KpiCard title="نشطون"            value={active}       icon={<Scissors     className="w-5 h-5" />} variant="primary" />
        <KpiCard title="مربوطون بسلفة"    value={advanceMapped} icon={<Link2       className="w-5 h-5" />} variant="success" />
        <KpiCard title="مربوطون بإيراد"   value={revenueMapped} icon={<Link2       className="w-5 h-5" />} variant="primary" />
        <KpiCard title="كامل الربط"       value={fullyMapped}  icon={<CheckCircle2 className="w-5 h-5" />} variant={fullyMapped === total && total > 0 ? 'success' : 'warning'} />
      </div>

      {/* ── Success Toast ── */}
      {successMessage && (
        <div className="flex items-center gap-2 p-3 rounded-lg border border-success/30 bg-success/5 text-sm text-success">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {successMessage}
        </div>
      )}

      {lastAdded && (
        <div className="flex items-start gap-3 p-4 rounded-xl border border-success/30 bg-success/5">
          <CheckCircle2 className="w-5 h-5 text-success shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-success">تم إضافة الموظف بنجاح</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              <span className="font-medium text-foreground">{lastAdded.EmpName}</span>
              {' '}&mdash; تم إنشاء بند السلفة تلقائياً:{' '}
              <span className="font-mono text-primary">{lastAdded.AdvanceCatName}</span>
            </p>
          </div>
          <button onClick={() => setLastAdded(null)} className="text-muted-foreground/70 hover:text-foreground"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* ── Table ── */}
      <div className="overflow-hidden rounded-xl border border-border">
        <div className="px-4 py-3 border-b border-border bg-surface/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">قائمة الموظفين</h3>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <label className="text-xs text-muted-foreground">الوظيفة:</label>
                <Select
                    value={jobTypeFilter}
                    onValueChange={setJobTypeFilter}
                  >
                    <SelectTrigger className="h-11 w-40 text-base sm:h-8 sm:text-xs bg-surface-muted border-border text-foreground">
                      <SelectValue placeholder="الكل" />
                    </SelectTrigger>
                    <SelectContent className="bg-surface-muted border-border">
                      <SelectItem value="all" className="text-foreground text-xs">الكل</SelectItem>
                      <SelectItem value={JobType.BARBER}           className="text-foreground text-xs">{JobType.BARBER}</SelectItem>
                      <SelectItem value={JobType.SKIN_CARE}        className="text-foreground text-xs">{JobType.SKIN_CARE}</SelectItem>
                      <SelectItem value={JobType.ASSISTANT}        className="text-foreground text-xs">{JobType.ASSISTANT}</SelectItem>
                      <SelectItem value={JobType.ADMINISTRATIVE}   className="text-foreground text-xs">{JobType.ADMINISTRATIVE}</SelectItem>
                      <SelectItem value={JobType.MANAGER}          className="text-foreground text-xs">{JobType.MANAGER}</SelectItem>
                      <SelectItem value={JobType.RECEPTIONIST}     className="text-foreground text-xs">{JobType.RECEPTIONIST}</SelectItem>
                      <SelectItem value={JobType.BEAUTICIAN}       className="text-foreground text-xs">{JobType.BEAUTICIAN}</SelectItem>
                      <SelectItem value={JobType.MASSAGE_THERAPIST} className="text-foreground text-xs">{JobType.MASSAGE_THERAPIST}</SelectItem>
                      <SelectItem value={JobType.NAIL_TECHNICIAN}  className="text-foreground text-xs">{JobType.NAIL_TECHNICIAN}</SelectItem>
                      <SelectItem value={JobType.MAKEUP_ARTIST}    className="text-foreground text-xs">{JobType.MAKEUP_ARTIST}</SelectItem>
                      <SelectItem value={JobType.HAIR_STYLIST}     className="text-foreground text-xs">{JobType.HAIR_STYLIST}</SelectItem>
                      <SelectItem value={JobType.ESTHETICIAN}      className="text-foreground text-xs">{JobType.ESTHETICIAN}</SelectItem>
                      <SelectItem value={JobType.OTHER}            className="text-foreground text-xs">{JobType.OTHER}</SelectItem>
                    </SelectContent>
                  </Select>
              </div>
              {loading && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground/70" />}
            </div>
          </div>
        </div>

        {error && <div className="p-6 text-center text-sm text-destructive">{error}</div>}

        {!loading && !error && filteredEmployees.length === 0 && (
          <div className="p-12 text-center text-muted-foreground/70">
            <Users className="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p className="text-sm">{jobTypeFilter ? `لا يوجد موظفون بهذه الوظيفة: ${jobTypeFilter}` : 'لا يوجد موظفون بعد'}</p>
          </div>
        )}

        {filteredEmployees.length > 0 && (
          <>
                    {/* Mobile cards (<md): same fields/actions as the 12-col table below.
              WhatsApp input shares whatsappDrafts + saveEmployeeWhatsApp, so the
              confirm-before-save on blur/Enter behaves identically. */}
          <ul className="divide-y divide-border/60 md:hidden" aria-label="قائمة الموظفين">
            {filteredEmployees.map((emp) => {
              const badge = formatTargetBadge(emp);
              const badgeCls =
                badge.tone === 'ok'
                  ? 'bg-primary/10 text-primary border-primary/20'
                  : badge.tone === 'warn'
                    ? 'bg-warning-soft text-warning border-warning/20'
                    : 'bg-surface-muted text-muted-foreground border-border';
              return (
                <li key={emp.EmpID} className="space-y-3 p-4">
                  <div className="flex items-start gap-2.5">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-primary/10 text-primary">
                      {emp.ImageUrl?.trim() ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img loading="lazy" decoding="async" src={emp.ImageUrl.trim()} alt={emp.EmpName} className="h-full w-full object-cover" />
                      ) : (
                        <Scissors className="h-4 w-4" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-foreground">
                        {emp.EmpName}
                        {emp.PayrollScope === 'branch_monthly' && (
                          <span className="mr-2 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">VIP · مرتبات الفروع</span>
                        )}
                      </p>
                      {(emp.EmpNameEn || emp.Job) && (
                        <p className="text-xs text-muted-foreground/70">
                          <bdi>{[emp.EmpNameEn, emp.Job].filter(Boolean).join(' · ')}</bdi>
                        </p>
                      )}
                      <p className="mt-0.5 text-[11px] text-muted-foreground/70">
                        #<bdi className="font-mono tabular-nums">{emp.EmpID}</bdi>
                        {' · '}ترتيب <bdi className="font-mono tabular-nums">{emp.DisplaySortOrder ?? 999}</bdi>
                      </p>
                    </div>
                    {emp.isActive ? (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-success/20 bg-success/10 px-2 py-0.5 text-xs font-medium text-success">
                        <span className="h-1.5 w-1.5 rounded-full bg-success" /> نشط
                      </span>
                    ) : (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface-muted/50 px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" /> غير نشط
                      </span>
                    )}
                  </div>

                  <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                    <div>
                      <dt className="text-muted-foreground/70">نوع التوظيف</dt>
                      <dd className="mt-0.5">
                        <span className="inline-flex rounded-full border border-border bg-surface-muted px-2 py-0.5">
                          {emp.employmentTypeLabel || labelEmploymentType(emp.EmploymentType)}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground/70">المحاسبة</dt>
                      <dd className="mt-0.5">
                        <span className="inline-flex rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-primary">
                          {emp.payrollMethodLabel || labelPayrollMethod(emp.PayrollMethod)}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground/70">الإجازة</dt>
                      <dd className="mt-0.5 text-muted-foreground">
                        {emp.EmploymentType === 'full_time'
                          ? emp.dayOffPolicyLabel || labelDayOffPolicy(emp.DayOffPolicy)
                          : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground/70">الرواتب</dt>
                      <dd className="mt-0.5">
                        {emp.IsPayrollEnabled !== false ? (
                          <span className="inline-flex items-center gap-1 text-success">
                            <span className="h-1.5 w-1.5 rounded-full bg-success" />مفعلة
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-muted-foreground">
                            <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" />موقوفة
                          </span>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground/70">التارجت</dt>
                      <dd className="mt-0.5">
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${badgeCls}`}>{badge.label}</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground/70">الربط المالي</dt>
                      <dd className="mt-0.5">
                        {emp.AdvanceExpINID && emp.RevenueExpINID ? (
                          <span className="inline-flex items-center gap-1.5 text-success"><CheckCircle2 className="h-3.5 w-3.5" />كامل</span>
                        ) : emp.AdvanceExpINID || emp.RevenueExpINID ? (
                          <span className="inline-flex items-center gap-1.5 text-primary"><AlertCircle className="h-3.5 w-3.5" />جزئي</span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-destructive"><X className="h-3.5 w-3.5" />لا يوجد</span>
                        )}
                        {(emp.AdvanceCatName || emp.RevenueCatName) && (
                          <span className="mt-1 block text-[10px] text-muted-foreground/70">
                            {[emp.AdvanceCatName, emp.RevenueCatName].filter(Boolean).join(' · ')}
                          </span>
                        )}
                      </dd>
                    </div>
                  </dl>

                  <div>
                    <label htmlFor={`emp-whatsapp-mobile-${emp.EmpID}`} className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <MessageCircle className="h-3.5 w-3.5 text-success" /> واتساب
                      {savingWhatsAppId === emp.EmpID && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    </label>
                    <Input
                      id={`emp-whatsapp-mobile-${emp.EmpID}`}
                      value={whatsappDrafts[emp.EmpID] ?? emp.WhatsApp ?? emp.Mobile ?? ''}
                      onChange={(e) =>
                        setWhatsappDrafts((prev) => ({ ...prev, [emp.EmpID]: e.target.value }))
                      }
                      onBlur={() => { void saveEmployeeWhatsApp(emp.EmpID); }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      placeholder="01xxxxxxxxx"
                      className="h-11 text-base font-mono tabular-nums"
                      inputMode="tel"
                      autoComplete="tel"
                      dir="ltr"
                      disabled={savingWhatsAppId === emp.EmpID}
                    />
                    <p className="mt-1 text-[11px] text-muted-foreground/70">يُحفظ عند الخروج من الحقل بعد التأكيد</p>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <Link
                      href={`/admin/hr/employees/${emp.EmpID}/branch-schedule`}
                      className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'min-h-11 gap-1 text-xs')}
                    >
                      <CalendarRange className="h-3.5 w-3.5" /> الفروع ومواعيد العمل
                    </Link>
                    <Button type="button" variant="outline" size="sm" className="min-h-11 gap-1 text-xs" onClick={() => openEditModal(emp)}>
                      <Pencil className="h-3.5 w-3.5" /> تعديل الموظف
                    </Button>
                    <Button
                      type="button" variant="outline" size="sm" className="min-h-11 gap-1 text-xs"
                      onClick={() => { setTargetEmployee(emp); setTargetModalOpen(true); }}
                    >
                      <Target className="h-3.5 w-3.5" /> إعداد التارجت
                    </Button>
                    <Button type="button" variant="outline" size="sm" className="min-h-11 gap-1 text-xs" onClick={() => openFinanceModal(emp)}>
                      <Link2 className="h-3.5 w-3.5" /> الربط المالي
                    </Button>
                    {emp.isActive ? (
                      <Button
                        type="button" variant="outline" size="sm"
                        className="col-span-2 min-h-11 gap-1 text-xs text-destructive"
                        onClick={() => deactivateEmployee(emp.EmpID)}
                      >
                        <UserX className="h-3.5 w-3.5" /> إيقاف
                      </Button>
                    ) : (
                      <Button
                        type="button" variant="outline" size="sm"
                        className="col-span-2 min-h-11 gap-1 text-xs"
                        onClick={() => activateEmployee(emp.EmpID)}
                      >
                        <UserCheck className="h-3.5 w-3.5" /> تفعيل
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="hidden overflow-x-auto overscroll-x-contain md:block">
          <table className="w-full min-w-[72rem] text-sm">
            <thead>
              <tr className="border-b border-border text-muted-foreground/70 text-xs uppercase tracking-wider">
                <th className="px-4 py-3 text-right font-medium">#</th>
                <th className="px-4 py-3 text-right font-medium">ترتيب</th>
                <th className="px-4 py-3 text-right font-medium">الموظف</th>
                <th className="px-4 py-3 text-right font-medium">نوع التوظيف</th>
                <th className="px-4 py-3 text-right font-medium">المحاسبة</th>
                <th className="px-4 py-3 text-right font-medium">الإجازة</th>
                <th className="px-4 py-3 text-right font-medium">الرواتب</th>
                <th className="px-4 py-3 text-right font-medium">واتساب</th>
                <th className="px-4 py-3 text-right font-medium">الحالة</th>
                <th className="px-4 py-3 text-right font-medium">التارجت</th>
                <th className="px-4 py-3 text-right font-medium">الربط المالي</th>
                <th className="px-4 py-3 text-right font-medium">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {filteredEmployees.map((emp) => (
                <tr key={emp.EmpID} className="hover:bg-surface-muted/30 transition-colors">
                  <td className="px-4 py-3 text-muted-foreground/70 font-mono text-xs">{emp.EmpID}</td>
                  <td className="px-4 py-3 text-muted-foreground font-mono text-xs tabular-nums">
                    {emp.DisplaySortOrder ?? 999}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <div className="flex items-center justify-center w-9 h-9 rounded-full bg-primary/10 text-primary shrink-0 overflow-hidden border border-border">
                        {emp.ImageUrl?.trim() ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img loading="lazy" decoding="async"
                            src={emp.ImageUrl.trim()}
                            alt={emp.EmpName}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Scissors className="w-3.5 h-3.5" />
                        )}
                      </div>
                      <div>
                        <span className="font-medium text-foreground">{emp.EmpName}</span>
                        {emp.PayrollScope === "branch_monthly" && <span className="mr-2 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">VIP · مرتبات الفروع</span>}
                        {(emp.EmpNameEn || emp.Job) && (
                          <p className="text-xs text-muted-foreground/70">
                            {[emp.EmpNameEn, emp.Job].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex px-2 py-0.5 rounded-full text-xs bg-surface-muted border border-border">
                      {emp.employmentTypeLabel || labelEmploymentType(emp.EmploymentType)}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex px-2 py-0.5 rounded-full text-xs bg-primary/10 text-primary border border-primary/20">
                      {emp.payrollMethodLabel || labelPayrollMethod(emp.PayrollMethod)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">
                    {emp.EmploymentType === 'full_time'
                      ? emp.dayOffPolicyLabel || labelDayOffPolicy(emp.DayOffPolicy)
                      : '—'}
                  </td>
                  <td className="px-4 py-3">
                    {emp.IsPayrollEnabled !== false ? (
                      <span className="inline-flex items-center gap-1 text-xs text-success">
                        <span className="w-1.5 h-1.5 rounded-full bg-success" />
                        مفعلة
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground" />
                        موقوفة
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 min-w-[180px]">
                    <div className="flex items-center gap-2">
                      <MessageCircle className="w-3.5 h-3.5 text-success shrink-0" />
                      <Input
                        value={whatsappDrafts[emp.EmpID] ?? emp.WhatsApp ?? emp.Mobile ?? ''}
                        onChange={(e) =>
                          setWhatsappDrafts((prev) => ({ ...prev, [emp.EmpID]: e.target.value }))
                        }
                        onBlur={() => { void saveEmployeeWhatsApp(emp.EmpID); }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.currentTarget.blur();
                          }
                        }}
                        placeholder="01xxxxxxxxx"
                        className="h-11 text-base font-mono sm:h-8 sm:text-xs" inputMode="tel"
                        dir="ltr"
                        disabled={savingWhatsAppId === emp.EmpID}
                      />
                      {savingWhatsAppId === emp.EmpID && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground shrink-0" />
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {emp.isActive ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-success/10 text-success border border-success/20">
                        <span className="w-1.5 h-1.5 rounded-full bg-success" /> نشط
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-surface-muted/50 text-muted-foreground border border-border">
                        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground" /> غير نشط
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {(() => {
                      const badge = formatTargetBadge(emp);
                      const cls =
                        badge.tone === 'ok'
                          ? 'bg-primary/10 text-primary border-primary/20'
                          : badge.tone === 'warn'
                            ? 'bg-warning-soft text-warning border-warning/20'
                            : 'bg-surface-muted text-muted-foreground border-border';
                      return (
                        <span className={`inline-flex max-w-[180px] px-2 py-0.5 rounded-full text-[11px] border ${cls}`}>
                          {badge.label}
                        </span>
                      );
                    })()}
                  </td>
                  <td className="px-4 py-3">
                    {emp.AdvanceExpINID && emp.RevenueExpINID ? (
                      <span className="inline-flex items-center gap-1.5 text-xs text-success"><CheckCircle2 className="w-3.5 h-3.5" />كامل</span>
                    ) : emp.AdvanceExpINID || emp.RevenueExpINID ? (
                      <span className="inline-flex items-center gap-1.5 text-xs text-primary"><AlertCircle className="w-3.5 h-3.5" />جزئي</span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs text-destructive"><X className="w-3.5 h-3.5" />لا يوجد</span>
                    )}
                    {(emp.AdvanceCatName || emp.RevenueCatName) && (
                      <p className="text-[10px] text-muted-foreground/70 mt-1 truncate max-w-[140px]">
                        {[emp.AdvanceCatName, emp.RevenueCatName].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3 text-left">
                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                      <Link
                        href={`/admin/hr/employees/${emp.EmpID}/branch-schedule`}
                        className={cn(
                          buttonVariants({ variant: 'secondary', size: 'sm' }),
                          'gap-1 text-xs h-8',
                        )}
                        title="الفروع ومواعيد العمل"
                      >
                        <CalendarRange className="w-3 h-3" />
                        الفروع ومواعيد العمل
                      </Link>
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          className={cn(
                            buttonVariants({ variant: 'outline', size: 'sm' }),
                            'gap-1 text-xs h-8',
                          )}
                        >
                          <MoreHorizontal className="w-3 h-3" />
                          إدارة العمل
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-[200px]">
                          <DropdownMenuItem onClick={() => openEditModal(emp)}>
                            <Pencil className="w-3.5 h-3.5 ml-2" />
                            تعديل الموظف
                          </DropdownMenuItem>
                          {process.env.NEXT_PUBLIC_PUBLIC_PROFILES_ADMIN_ENABLED === 'true' && emp.isActive && ['حلاق', 'مساعد', 'barber'].includes(String(emp.Job ?? '').trim().toLowerCase()) && (
                            <DropdownMenuItem onClick={() => setPublicProfileEmployee(emp)}>
                              <Scissors className="w-3.5 h-3.5 ml-2" />
                              الملف العام على الموقع
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem asChild>
                            <Link href={`/admin/hr/employees/${emp.EmpID}/branch-schedule`}>
                              <CalendarRange className="w-3.5 h-3.5 ml-2" />
                              الفروع ومواعيد العمل
                            </Link>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => {
                              setTargetEmployee(emp);
                              setTargetModalOpen(true);
                            }}
                          >
                            <Target className="w-3.5 h-3.5 ml-2" />
                            إعداد التارجت
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => openFinanceModal(emp)}>
                            <Link2 className="w-3.5 h-3.5 ml-2" />
                            الربط المالي
                          </DropdownMenuItem>
                          {emp.isActive ? (
                            <DropdownMenuItem
                              onClick={() => deactivateEmployee(emp.EmpID)}
                              className="text-destructive"
                            >
                              <UserX className="w-3.5 h-3.5 ml-2" />
                              إيقاف
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem onClick={() => activateEmployee(emp.EmpID)}>
                              <UserCheck className="w-3.5 h-3.5 ml-2" />
                              تفعيل
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          </>
        )}
      </div>

      {publicProfileEmployee && <BarberPublicProfileDialog key={publicProfileEmployee.EmpID} employee={publicProfileEmployee} onClose={() => setPublicProfileEmployee(null)} />}

      <EmployeeHrFormModal
        open={hrFormOpen}
        onOpenChange={setHrFormOpen}
        mode={hrFormMode}
        employee={hrFormEmployee}
        onSaved={handleHrSaved}
      />

      {targetEmployee && (
        <EmployeeTargetSettingsModal
          open={targetModalOpen}
          onClose={() => {
            setTargetModalOpen(false);
            setTargetEmployee(null);
          }}
          empId={targetEmployee.EmpID}
          empName={targetEmployee.EmpName}
          onSuccess={(msg) => setSuccessMessage(msg)}
          onSaved={() => { void load(); }}
        />
      )}

      {/* ── Finance Mapping Modal ── */}
      <Dialog open={financeModalOpen} onOpenChange={(v) => { if (!v) closeFinanceModal(); }}>
        <DialogContent className="sm:max-w-2xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Link2 className="w-5 h-5 text-primary" />
              تعديل الربط المالي - {selectedEmployee?.EmpName}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-6 pt-1">
            {financeError && <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/5 text-sm text-destructive">{financeError}</div>}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium">تصنيف السلفة</label>
                {selectedAdvance && (
                  <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1 border-destructive/30 text-destructive hover:bg-destructive/10" onClick={() => deleteFinanceMapping('advance')}>
                    <X className="w-3 h-3" />حذف
                  </Button>
                )}
              </div>
              <Select value={selectedAdvance} onValueChange={setSelectedAdvance}>
                <SelectTrigger className="text-right"><SelectValue placeholder="اختر تصنيف السلفة" /></SelectTrigger>
                <SelectContent>{advanceCategories.map(cat => <SelectItem key={cat.ExpINID} value={cat.ExpINID.toString()}>{cat.CatName}</SelectItem>)}</SelectContent>
              </Select>
              {selectedEmployee?.AdvanceCatName && <p className="text-xs text-muted-foreground/70">الحالي: <span className="font-mono text-primary">{selectedEmployee.AdvanceCatName}</span></p>}
            </div>
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium">تصنيف الإيراد</label>
                {selectedRevenue && (
                  <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1 border-destructive/30 text-destructive hover:bg-destructive/10" onClick={() => deleteFinanceMapping('revenue')}>
                    <X className="w-3 h-3" />حذف
                  </Button>
                )}
              </div>
              <Select value={selectedRevenue} onValueChange={setSelectedRevenue}>
                <SelectTrigger className="text-right"><SelectValue placeholder="اختر تصنيف الإيراد" /></SelectTrigger>
                <SelectContent>{revenueCategories.map(cat => <SelectItem key={cat.ExpINID} value={cat.ExpINID.toString()}>{cat.CatName}</SelectItem>)}</SelectContent>
              </Select>
              {selectedEmployee?.RevenueCatName && <p className="text-xs text-muted-foreground/70">الحالي: <span className="font-mono text-primary">{selectedEmployee.RevenueCatName}</span></p>}
            </div>
            <div className="rounded-lg border border-border/50 bg-surface-muted/40 p-3 space-y-1.5 text-xs text-muted-foreground">
              <p className="font-semibold text-foreground text-sm mb-2">ملاحظات هامة:</p>
              <div className="flex items-center gap-2"><span className="w-5 h-5 rounded-full bg-info/10 text-info flex items-center justify-center text-[10px] font-bold shrink-0">!</span><span>السلفة تستخدم لتتبع سلف الموظفين من المصروفات</span></div>
              <div className="flex items-center gap-2"><span className="w-5 h-5 rounded-full bg-success/10 text-success flex items-center justify-center text-[10px] font-bold shrink-0">!</span><span>الإيراد يستخدم لتصنيف إيرادات الموظف في التقارير المالية</span></div>
            </div>
            <div className="flex gap-2 justify-end" dir="ltr">
              <Button variant="outline" onClick={closeFinanceModal} disabled={financeSaving}>إلغاء</Button>
              <Button onClick={saveFinanceMapping} disabled={financeSaving || (!selectedAdvance && !selectedRevenue)} className="bg-primary hover:bg-primary/90 gap-2">
                {financeSaving ? <><Loader2 className="w-4 h-4 animate-spin" />جاري الحفظ...</> : <><CheckCircle2 className="w-4 h-4" />حفظ التعديلات</>}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Auto Mapping Modal ── */}
      <Dialog open={showAutoMappingModal} onOpenChange={(v) => { if (!v) setShowAutoMappingModal(false); }}>
        <DialogContent className="sm:max-w-3xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Zap className="w-5 h-5 text-info" />الربط التلقائي للإيرادات</DialogTitle>
          </DialogHeader>
          <div className="space-y-6 pt-1">
            {autoMappingResult && (
              <>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="bg-surface-muted/50 rounded-lg p-3 text-center">
                    <p className="text-2xl font-bold text-foreground">{autoMappingResult?.unmappedCount || 0}</p>
                    <p className="text-xs text-muted-foreground">موظف بدون ربط</p>
                  </div>
                  {autoMappingResult?.statistics && (
                    <>
                      <div className="bg-info/10 rounded-lg p-3 text-center border border-info/30">
                        <p className="text-2xl font-bold text-info">{autoMappingResult.statistics?.smartMappings}</p>
                        <p className="text-xs text-muted-foreground">ربط ذكي</p>
                      </div>
                      <div className="bg-primary/10 rounded-lg p-3 text-center border border-primary/30">
                        <p className="text-2xl font-bold text-primary">{autoMappingResult.statistics?.individualMappings}</p>
                        <p className="text-xs text-muted-foreground">ربط فردي</p>
                      </div>
                      <div className="bg-success/10 rounded-lg p-3 text-center border border-success/30">
                        <p className="text-2xl font-bold text-success">{autoMappingResult.statistics?.coverage}%</p>
                        <p className="text-xs text-muted-foreground">نسبة التغطية</p>
                      </div>
                    </>
                  )}
                </div>
                {autoMappingResult?.previewMappings && (
                  <div>
                    <h3 className="text-sm font-semibold text-foreground mb-3">معاينة الربط المقترح:</h3>
                    <div className="max-h-60 overflow-auto rounded-lg border border-border">
                      <table className="w-full text-sm">
                        <thead className="bg-surface/50 sticky top-0">
                          <tr className="text-muted-foreground/70 text-xs uppercase tracking-wider">
                            <th className="px-3 py-2 text-right">الموظف</th>
                            <th className="px-3 py-2 text-right">الوظيفة</th>
                            <th className="px-3 py-2 text-right">تصنيف الإيراد</th>
                            <th className="px-3 py-2 text-right">نوع الربط</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/60">
                          {autoMappingResult.previewMappings.map((mapping: any, idx: number) => (
                            <tr key={idx} className="hover:bg-surface-muted/30">
                              <td className="px-3 py-2 font-medium text-foreground">{mapping.empName}</td>
                              <td className="px-3 py-2 text-muted-foreground">{mapping.job || '—'}</td>
                              <td className="px-3 py-2 text-foreground">{mapping.category}</td>
                              <td className="px-3 py-2">
                                {mapping.type === 'smart'
                                  ? <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-info/10 text-info border border-info/20"><span className="w-1.5 h-1.5 rounded-full bg-info" />ذكي</span>
                                  : <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-primary/10 text-primary border border-primary/20"><span className="w-1.5 h-1.5 rounded-full bg-primary" />فردي</span>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
            {!autoMappingResult?.mappings && (
              <div className="rounded-lg border border-border/50 bg-surface-muted/40 p-3 space-y-1.5 text-xs text-muted-foreground">
                <p className="font-semibold text-foreground text-sm mb-2">كيف يعمل الربط التلقائي:</p>
                <div className="flex items-center gap-2"><span className="w-5 h-5 rounded-full bg-info/10 text-info flex items-center justify-center text-[10px] font-bold shrink-0">1</span><span>يبحث عن تطابق اسم الموظف مع تصنيفات الإيرادات الموجودة</span></div>
                <div className="flex items-center gap-2"><span className="w-5 h-5 rounded-full bg-info/10 text-info flex items-center justify-center text-[10px] font-bold shrink-0">2</span><span>إذا وجد تطابق، يستخدم التصنيف المطابق (ربط ذكي)</span></div>
                <div className="flex items-center gap-2"><span className="w-5 h-5 rounded-full bg-primary/10 text-primary flex items-center justify-center text-[10px] font-bold shrink-0">3</span><span>إذا لم يجد تطابق، ينشئ "ايراد (اسم الموظف)" (ربط فردي)</span></div>
              </div>
            )}
            <div className="flex gap-2 justify-end" dir="ltr">
              <Button variant="outline" onClick={() => setShowAutoMappingModal(false)}>إغلاق</Button>
              {!autoMappingResult?.mappings && autoMappingResult?.previewMappings && (
                <Button onClick={executeAutoMapping} disabled={autoMapping} className="bg-info hover:bg-info/90 gap-2">
                  {autoMapping ? <><Loader2 className="w-4 h-4 animate-spin" />جاري التنفيذ...</> : <><Zap className="w-4 h-4" />تنفيذ الربط التلقائي</>}
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Work Hours Modal ── */}
      <Dialog open={workHoursModalOpen} onOpenChange={setWorkHoursModalOpen}>
        <DialogContent className="sm:max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Clock className="w-5 h-5 text-info" />تعديل مواعيد العمل</DialogTitle>
          </DialogHeader>
          {selectedWorkHoursEmployee && (
            <div className="space-y-4">
              <div className="text-sm text-muted-foreground">الموظف: <span className="font-medium text-foreground">{selectedWorkHoursEmployee.EmpName}</span></div>
              {workHoursError && <div className="flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-destructive text-sm"><AlertCircle className="w-4 h-4" />{workHoursError}</div>}
              {workHoursSuccess && <div className="flex items-center gap-2 p-3 bg-success/10 border border-success/30 rounded-lg text-success text-sm"><CheckCircle2 className="w-4 h-4" />{workHoursSuccess}</div>}
              <div className="space-y-3">
                <div>
                  <label className="text-sm font-medium text-foreground block mb-1">وقت بداية العمل</label>
                  <Input type="time" value={checkInTime} onChange={(e) => setCheckInTime(e.target.value)} className="bg-surface-muted border-border text-foreground" />
                </div>
                <div>
                  <label className="text-sm font-medium text-foreground block mb-1">وقت نهاية العمل</label>
                  <Input type="time" value={checkOutTime} onChange={(e) => setCheckOutTime(e.target.value)} className="bg-surface-muted border-border text-foreground" />
                </div>
                {checkInTime && checkOutTime && (parseTimeToMinutes(checkOutTime) ?? 0) < (parseTimeToMinutes(checkInTime) ?? 0) && (
                  <div className="flex items-center gap-2 p-2 bg-info/10 border border-info/30 rounded-lg text-info text-xs"><AlertCircle className="w-3 h-3" />هذا الموعد يمتد لليوم التالي</div>
                )}
                <div>
                  <label className="text-sm font-medium text-foreground block mb-1">ملاحظات (اختياري)</label>
                  <textarea value={workNotes} onChange={(e) => setWorkNotes(e.target.value)} placeholder="أي ملاحظات حول مواعيد العمل..." className="w-full px-3 py-2 bg-surface-muted border border-border rounded-lg text-foreground placeholder:text-muted-foreground/70 resize-none h-20 text-sm" maxLength={250} />
                </div>
              </div>
              <div className="flex gap-2 pt-2">
                <Button onClick={handleWorkHoursSave} disabled={workHoursSaving} className="flex-1 bg-info hover:bg-info/90">
                  {workHoursSaving ? <><Loader2 className="w-4 h-4 animate-spin ml-2" />جاري الحفظ...</> : <><CheckCircle2 className="w-4 h-4 ml-2" />حفظ</>}
                </Button>
                <Button variant="outline" onClick={() => setWorkHoursModalOpen(false)} disabled={workHoursSaving} className="flex-1">إلغاء</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Employee Status Modal ── */}
      <Dialog open={inactiveModalOpen} onOpenChange={setInactiveModalOpen}>
        <DialogContent
          dir="rtl"
          className={cn(
            'sm:max-w-3xl p-0 gap-0 overflow-hidden',
            'flex flex-col max-h-[min(90dvh,720px)]',
            'top-[5dvh] translate-y-0 sm:top-[5dvh]',
          )}
        >
          <DialogHeader className="shrink-0 px-4 pt-4 pb-3 ps-12 border-b border-border/60">
            <DialogTitle className="flex items-center gap-2">
              <Users className="w-5 h-5 text-primary" />
              إدارة نشاط الموظفين
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-xs mt-1">
              تفعيل أو إيقاف الموظفين دون مغادرة الصفحة
            </DialogDescription>
          </DialogHeader>

          <div className="shrink-0 px-4 pt-3">
            <div className="flex gap-1 p-1 bg-surface/60 border border-border/60 rounded-xl w-full sm:w-fit">
              <button
                type="button"
                onClick={() => setStatusTab('inactive')}
                className={`flex flex-1 sm:flex-initial items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                  statusTab === 'inactive'
                    ? 'bg-surface-muted/80 text-foreground border border-border'
                    : 'text-muted-foreground hover:text-foreground hover:bg-surface-muted/60'
                }`}
              >
                <UserX className="w-4 h-4" />
                غير النشطين
                {inactiveEmployees.length > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full text-xs bg-muted text-muted-foreground">
                    {inactiveEmployees.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setStatusTab('active')}
                className={`flex flex-1 sm:flex-initial items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                  statusTab === 'active'
                    ? 'bg-success/20 text-success border border-success/30'
                    : 'text-muted-foreground hover:text-foreground hover:bg-surface-muted/60'
                }`}
              >
                <UserCheck className="w-4 h-4" />
                النشطون
                <span className="px-1.5 py-0.5 rounded-full text-xs bg-success/20 text-success">
                  {employees.length}
                </span>
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-auto overscroll-contain px-4 py-3">
            {deleteError && (
              <div className="mb-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{deleteError}</span>
              </div>
            )}
            {loadingInactive ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="w-6 h-6 animate-spin text-muted-foreground/70" />
              </div>
            ) : statusTab === 'inactive' ? (
              inactiveEmployees.length === 0 ? (
                <div className="py-12 text-center border border-dashed border-border rounded-xl">
                  <UserCheck className="w-12 h-12 mx-auto mb-3 text-muted-foreground/60" />
                  <p className="text-sm text-muted-foreground/70">جميع الموظفين نشطون</p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface/40 px-3 py-2">
                    <button
                      type="button"
                      onClick={toggleSelectAllInactive}
                      disabled={bulkDeleting}
                      className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      <input
                        type="checkbox"
                        readOnly
                        checked={inactiveEmployees.length > 0 && selectedInactiveIds.length === inactiveEmployees.length}
                        className="h-4 w-4 accent-current"
                      />
                      تحديد الكل
                    </button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={bulkDeleteInactiveEmployees}
                      disabled={selectedInactiveIds.length === 0 || bulkDeleting || deletingId !== null}
                      className="gap-1.5 border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive text-xs"
                    >
                      {bulkDeleting ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          جاري حذف المحددين...
                        </>
                      ) : (
                        <>
                          <Trash2 className="w-3.5 h-3.5" />
                          حذف المحددين{selectedInactiveIds.length > 0 ? ` (${selectedInactiveIds.length})` : ''}
                        </>
                      )}
                    </Button>
                  </div>
                  <div className="rounded-lg border border-border overflow-x-auto overscroll-x-contain">
                  <table className="w-full min-w-[36rem] text-sm">
                    <thead className="sticky top-0 z-10 bg-surface/95 backdrop-blur-sm">
                      <tr className="border-b border-border text-muted-foreground/70 text-xs tracking-wider">
                        <th className="w-10 px-3 py-3 text-center font-medium">
                          <input
                            type="checkbox"
                            aria-label="تحديد كل الموظفين غير النشطين"
                            checked={inactiveEmployees.length > 0 && selectedInactiveIds.length === inactiveEmployees.length}
                            onChange={toggleSelectAllInactive}
                            disabled={bulkDeleting}
                            className="h-4 w-4 accent-current"
                          />
                        </th>
                        <th className="px-4 py-3 text-right font-medium">#</th>
                        <th className="px-4 py-3 text-right font-medium">الموظف</th>
                        <th className="px-4 py-3 text-right font-medium">الوظيفة</th>
                        <th className="px-4 py-3 text-right font-medium">إجراءات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {inactiveEmployees.map((emp) => (
                        <tr key={emp.EmpID} className={`transition-colors ${selectedInactiveIds.includes(emp.EmpID) ? 'bg-destructive/5' : 'hover:bg-surface-muted/30'}`}>
                          <td className="px-3 py-3 text-center">
                            <input
                              type="checkbox"
                              aria-label={`تحديد ${emp.EmpName}`}
                              checked={selectedInactiveIds.includes(emp.EmpID)}
                              onChange={() => toggleInactiveSelection(emp.EmpID)}
                              disabled={bulkDeleting || deletingId === emp.EmpID}
                              className="h-4 w-4 accent-current"
                            />
                          </td>
                          <td className="px-4 py-3 text-muted-foreground/70 font-mono text-xs">
                            {emp.EmpID}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <div className="flex items-center justify-center w-8 h-8 rounded-full bg-surface-muted/50 text-muted-foreground/70 shrink-0">
                                <UserX className="w-3.5 h-3.5" />
                              </div>
                              <span className="font-medium text-foreground">{emp.EmpName}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            {emp.Job ? (
                              <span className="text-xs text-muted-foreground">{emp.Job}</span>
                            ) : (
                              <span className="text-xs text-muted-foreground/60 italic">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <Button
                                size="sm"
                                onClick={() => activateEmployee(emp.EmpID)}
                                disabled={activatingId === emp.EmpID || deletingId === emp.EmpID || bulkDeleting}
                                className="gap-1.5 bg-success hover:bg-success/90 text-xs"
                              >
                                {activatingId === emp.EmpID ? (
                                  <>
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                    جاري...
                                  </>
                                ) : (
                                  <>
                                    <UserCheck className="w-3 h-3" />
                                    تفعيل
                                  </>
                                )}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => hardDeleteEmployee(emp)}
                                disabled={deletingId === emp.EmpID || activatingId === emp.EmpID || bulkDeleting}
                                className="gap-1.5 border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive text-xs"
                              >
                                {deletingId === emp.EmpID ? (
                                  <>
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                    جاري الحذف...
                                  </>
                                ) : (
                                  <>
                                    <Trash2 className="w-3 h-3" />
                                    حذف نهائي
                                  </>
                                )}
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                </div>
              )
            ) : employees.length === 0 ? (
              <div className="py-12 text-center border border-dashed border-border rounded-xl">
                <UserX className="w-12 h-12 mx-auto mb-3 text-muted-foreground/60" />
                <p className="text-sm text-muted-foreground/70">لا يوجد موظفون نشطون</p>
              </div>
            ) : (
              <div className="rounded-lg border border-border overflow-x-auto overscroll-x-contain">
                <table className="w-full min-w-[32rem] text-sm">
                  <thead className="sticky top-0 z-10 bg-surface/95 backdrop-blur-sm">
                    <tr className="border-b border-border text-muted-foreground/70 text-xs tracking-wider">
                      <th className="px-4 py-3 text-right font-medium">#</th>
                      <th className="px-4 py-3 text-right font-medium">الموظف</th>
                      <th className="px-4 py-3 text-right font-medium">الوظيفة</th>
                      <th className="px-4 py-3 text-right font-medium">إجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {employees.map((emp) => (
                      <tr key={emp.EmpID} className="hover:bg-surface-muted/30 transition-colors">
                        <td className="px-4 py-3 text-muted-foreground/70 font-mono text-xs">
                          {emp.EmpID}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <div className="flex items-center justify-center w-8 h-8 rounded-full bg-success/10 text-success shrink-0">
                              <UserCheck className="w-3.5 h-3.5" />
                            </div>
                            <span className="font-medium text-foreground">{emp.EmpName}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          {emp.Job ? (
                            <span className="text-xs text-muted-foreground">{emp.Job}</span>
                          ) : (
                            <span className="text-xs text-muted-foreground/60 italic">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => deactivateEmployee(emp.EmpID)}
                            disabled={deactivatingId === emp.EmpID}
                            className="gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive/80 text-xs"
                          >
                            {deactivatingId === emp.EmpID ? (
                              <>
                                <Loader2 className="w-3 h-3 animate-spin" />
                                جاري...
                              </>
                            ) : (
                              <>
                                <UserX className="w-3 h-3" />
                                إيقاف
                              </>
                            )}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <DialogFooter className="shrink-0 mx-0 mb-0 rounded-none border-border/60">
            <Button variant="outline" onClick={() => setInactiveModalOpen(false)}>
              إغلاق
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ══════════════════════════════════════════════════════
   PANEL — Employee Advances Report
   ══════════════════════════════════════════════════════ */
const ARABIC_MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

function AdvancesReportPanel() {
  const now   = new Date();
  const [year,  setYear]  = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);

  const years = Array.from({ length: 4 }, (_, i) => now.getFullYear() - i);

  return (
    <div className="space-y-5">
      {/* ── Header + Filters ── */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Wallet className="w-4 h-4 text-primary" />
          <span>سلف وإيرادات الموظفين حسب الشهر</span>
        </div>
        <div className="flex items-center gap-2 mr-auto">
          <Select value={String(month)} onValueChange={v => setMonth(Number(v))}>
            <SelectTrigger className="w-36 h-9 text-sm bg-surface border-border text-foreground">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-surface border-border">
              {ARABIC_MONTHS.map((label, i) => (
                <SelectItem key={i + 1} value={String(i + 1)} className="text-foreground text-sm">
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={String(year)} onValueChange={v => setYear(Number(v))}>
            <SelectTrigger className="w-28 h-9 text-sm bg-surface border-border text-foreground">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-surface border-border">
              {years.map(y => (
                <SelectItem key={y} value={String(y)} className="text-foreground text-sm">{y}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <EmployeeAdvancesSection year={year} month={month} />
    </div>
  );
}

