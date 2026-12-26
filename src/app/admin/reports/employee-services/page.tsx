'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Users, Scissors, Receipt, TrendingUp, Award, Star,
  Loader2, RefreshCw, AlertCircle, ChevronDown, ChevronUp,
  Download, Search, Calendar, BarChart3, Edit2, X, ArrowLeftRight,
} from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import KpiCard from '@/components/shared/KpiCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';

import {
  aggregateEmployeeServiceBreakdown,
  normalizeEmployeeServiceBreakdown,
  resolveBarberRevenue,
  sumEmployeeServiceBreakdown,
  type EmployeeServiceBreakdown,
} from '@/lib/services/employeeServiceBreakdown';
import { EMPTY_SERVICE_CATALOG } from '@/lib/services/tenantServiceCatalogConfig';
import { isBarberServiceCategory, type ServiceCategory } from '@/lib/services/classifyService';

type DetailCategoryFilter = 'all' | 'barber' | 'other';

const DETAIL_FILTER_CHIPS: { value: DetailCategoryFilter; label: string }[] = [
  { value: 'all', label: 'الكل' },
  { value: 'barber', label: 'شعر / شعر ودقن / دقن' },
  { value: 'other', label: 'خدمات أخرى' },
];

interface TopEmployee {
  empId: number;
  empName: string;
  totalAmount?: number;
  totalServices?: number;
}

interface Summary {
  totalAmount: number;
  totalGrossServiceRevenue?: number;
  totalAllocatedInvoiceDiscount?: number;
  totalActualInvoiceRevenue?: number;
  unattributedInvoiceRevenue?: number;
  treasuryComparableRevenue?: number;
  totalServices: number;
  totalInvoices: number;
  activeEmployees: number;
  topEmployeeByAmount: TopEmployee | null;
  topEmployeeByServices: TopEmployee | null;
}

interface EmployeeRow {
  empId: number;
  empName: string;
  servicesCount: number;
  invoicesCount: number;
  totalAmount: number;
  grossServiceRevenue?: number;
  allocatedInvoiceDiscount?: number;
  actualInvoiceRevenue?: number;
  avgServiceValue: number;
  lastOperationDate: string;
}

interface RevenueTotals {
  totalGrossServiceRevenue: number;
  totalAllocatedInvoiceDiscount: number;
  totalActualInvoiceRevenue: number;
  unattributedInvoiceRevenue: number;
  treasuryComparableRevenue: number;
}

interface ServiceBreakdownRow extends EmployeeServiceBreakdown {
  grossServiceRevenue?: number;
  allocatedInvoiceDiscount?: number;
  actualInvoiceRevenue?: number;
  invoiceCount?: number;
  serviceCount?: number;
}

interface DetailRow {
  empId: number;
  empName: string;
  invoiceId: number;
  invoiceType: string;
  operationDate: string;
  operationTime: string;
  serviceId: number;
  serviceName: string;
  serviceNameAr?: string;
  qty: number;
  unitPrice: number;
  discountValue: number;
  lineTotal: number;
  grossServiceValue?: number;
  allocatedInvoiceDiscount?: number;
  actualInvoiceRevenue?: number;
  invoiceGrandTotal?: number;
  invoiceSubTotal?: number;
  otherEmployeesOnInvoice?: { empId: number; empName: string }[];
  clientName: string;
  notes: string;
  serviceCategory: ServiceCategory;
}

interface ReportData {
  summary: Summary;
  employees: EmployeeRow[];
  serviceBreakdown: ServiceBreakdownRow[];
  revenueTotals?: RevenueTotals;
  details: DetailRow[];
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function getTodayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatCurrency(val: number | null | undefined): string {
  const amount = Number(val);
  return new Intl.NumberFormat('ar-EG-u-nu-latn', {
    style: 'currency',
    currency: 'EGP',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
}

function formatDate(dateStr: string): string {
  if (!dateStr) return '—';
  try {
    const d = new Date(dateStr + 'T00:00:00');
    return d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return dateStr;
  }
}

function exportCsv(
  employees: EmployeeRow[],
  details: DetailRow[],
  breakdown: ServiceBreakdownRow[],
  revenueTotals: RevenueTotals | undefined,
  from: string,
  to: string
) {
  const BOM = '\uFEFF';

  const empLines = [
    [
      'الموظف',
      'عدد الخدمات',
      'عدد الفواتير',
      'قيمة الشغل قبل الخصم',
      'خصومات الفواتير',
      'الإيراد الفعلي',
      'متوسط الخدمة (ج.م)',
      'آخر عملية',
    ],
    ...employees.map(e => [
      e.empName,
      e.servicesCount,
      e.invoicesCount,
      (e.grossServiceRevenue ?? e.totalAmount).toFixed(2),
      (e.allocatedInvoiceDiscount ?? 0).toFixed(2),
      (e.actualInvoiceRevenue ?? e.totalAmount).toFixed(2),
      e.avgServiceValue.toFixed(2),
      e.lastOperationDate,
    ]),
  ];

  const breakdownLines = [
    [
      'الصنايعي',
      'شعر / شعر ودقن / دقن',
      'الخدمات الأخرى',
      'إجمالي قيمة الخدمات',
      'نصيبه من الخصومات',
      'الفعلي بعد الخصم',
    ],
    ...breakdown.map(row => [
      row.employeeName,
      resolveBarberRevenue(row).toFixed(2),
      row.otherRevenue.toFixed(2),
      (row.grossServiceRevenue ?? row.totalRevenue).toFixed(2),
      (row.allocatedInvoiceDiscount ?? 0).toFixed(2),
      (row.actualInvoiceRevenue ?? row.totalRevenue).toFixed(2),
    ]),
  ];

  const detailLines = [
    [
      'الموظف',
      'رقم الفاتورة',
      'نوع الفاتورة',
      'التاريخ',
      'الوقت',
      'الخدمة',
      'الكمية',
      'قيمة الخدمة قبل خصم الفاتورة',
      'نصيب من خصم الفاتورة',
      'الفعلي بعد الخصم',
      'إجمالي الفاتورة',
      'موظفون آخرون',
      'العميل',
      'ملاحظات',
    ],
    ...details.map(d => [
      d.empName,
      d.invoiceId,
      d.invoiceType,
      d.operationDate,
      d.operationTime,
      d.serviceName,
      d.qty,
      (d.grossServiceValue ?? d.lineTotal).toFixed(2),
      (d.allocatedInvoiceDiscount ?? 0).toFixed(2),
      (d.actualInvoiceRevenue ?? d.lineTotal).toFixed(2),
      (d.invoiceGrandTotal ?? 0).toFixed(2),
      (d.otherEmployeesOnInvoice ?? []).map(e => e.empName).join(' | '),
      d.clientName,
      d.notes,
    ]),
  ];

  const totalsLines = revenueTotals
    ? [
        [],
        ['--- إجماليات الإيراد ---'],
        ['إجمالي الخدمات قبل الخصم', revenueTotals.totalGrossServiceRevenue.toFixed(2)],
        ['إجمالي خصومات الفواتير', revenueTotals.totalAllocatedInvoiceDiscount.toFixed(2)],
        ['صافي إيراد الفواتير الفعلي', revenueTotals.totalActualInvoiceRevenue.toFixed(2)],
        ['غير المنسوب للموظفين', revenueTotals.unattributedInvoiceRevenue.toFixed(2)],
        ['مقارنة الخزينة', revenueTotals.treasuryComparableRevenue.toFixed(2)],
      ]
    : [];

  const allLines = [
    [`تقرير خدمات الموظفين من ${from} إلى ${to}`],
    [],
    ['--- ملخص الموظفين ---'],
    ...empLines,
    [],
    ['--- تفصيل الصنايعية ---'],
    ...breakdownLines,
    [],
    ['--- تفاصيل الخدمات ---'],
    ...detailLines,
    ...totalsLines,
  ];

  const csv = BOM + allLines.map(row =>
    row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')
  ).join('\n');

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href     = url;
  link.download = `employee-services-${from}-to-${to}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

// ── Component ──────────────────────────────────────────────────────────────────

export default function EmployeeServicesReportPage() {
  const today = getTodayStr();

  const [fromDate,    setFromDate]    = useState(today);
  const [toDate,      setToDate]      = useState(today);
  const [employeeId,  setEmployeeId]  = useState<string>('all');
  const [data,        setData]        = useState<ReportData | null>(null);
  const [loading,     setLoading]     = useState(false);
  const [error,       setError]       = useState('');
  const [expandedEmp, setExpandedEmp] = useState<number | null>(null);
  const [empList,     setEmpList]     = useState<{ EmpID: number; EmpName: string }[]>([]);

  // ── Reassign modal state ────
  const [reassignTarget, setReassignTarget] = useState<DetailRow | null>(null);
  const [reassignNewEmpId, setReassignNewEmpId] = useState<string>('');
  const [reassignLoading, setReassignLoading] = useState(false);
  const [reassignError, setReassignError] = useState('');
  const [reassignSuccess, setReassignSuccess] = useState('');
  const [detailCategoryFilter, setDetailCategoryFilter] = useState<DetailCategoryFilter>('all');

  // Load employee dropdown on mount
  useEffect(() => {
    fetch('/api/employees')
      .then(r => r.json())
      .then((list: any[]) => {
        if (Array.isArray(list)) setEmpList(list);
      })
      .catch(() => {});
  }, []);

  const fetchReport = useCallback(async (fDate: string, tDate: string, empId: string) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ fromDate: fDate, toDate: tDate });
      if (empId !== 'all') params.set('employeeId', empId);
      const res  = await fetch(`/api/reports/employee-services?${params}`);
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'خطأ في تحميل التقرير');
      } else {
        setData(json);
        setExpandedEmp(null);
        setDetailCategoryFilter('all');
      }
    } catch {
      setError('خطأ في الاتصال بالخادم');
    } finally {
      setLoading(false);
    }
  }, []);

  // Auto-load on mount with defaults
  useEffect(() => {
    fetchReport(today, today, 'all');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleApply = () => fetchReport(fromDate, toDate, employeeId);

  // ── Reassign handler ────
  const handleReassign = async () => {
    if (!reassignTarget || !reassignNewEmpId) return;
    setReassignLoading(true);
    setReassignError('');
    setReassignSuccess('');
    try {
      const res = await fetch('/api/reports/employee-services/reassign', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoiceId: reassignTarget.invoiceId,
          invoiceType: reassignTarget.invoiceType,
          oldEmpId: reassignTarget.empId,
          newEmpId: parseInt(reassignNewEmpId),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setReassignError(json.error || 'خطأ في نقل الفاتورة');
      } else {
        setReassignSuccess(json.message || 'تم النقل بنجاح');
        // Refresh report after short delay
        setTimeout(() => {
          setReassignTarget(null);
          setReassignNewEmpId('');
          setReassignSuccess('');
          fetchReport(fromDate, toDate, employeeId);
        }, 1500);
      }
    } catch {
      setReassignError('خطأ في الاتصال بالخادم');
    } finally {
      setReassignLoading(false);
    }
  };

  const openReassignModal = (detail: DetailRow) => {
    setReassignTarget(detail);
    setReassignNewEmpId('');
    setReassignError('');
    setReassignSuccess('');
  };

  const handleReset = () => {
    setFromDate(today);
    setToDate(today);
    setEmployeeId('all');
    fetchReport(today, today, 'all');
  };

  // Details for expanded employee (optionally filtered by service category)
  const empDetails = (empId: number): DetailRow[] => {
    const rows = data?.details.filter(d => d.empId === empId) ?? [];
    if (detailCategoryFilter === 'all') return rows;
    if (detailCategoryFilter === 'barber') {
      return rows.filter(d => isBarberServiceCategory(d.serviceCategory));
    }
    return rows.filter(d => d.serviceCategory === 'other');
  };

  const breakdownRows = useMemo((): ServiceBreakdownRow[] => {
    if (!data) return [];

    if (data.serviceBreakdown?.length) {
      return data.serviceBreakdown.map((row) => normalizeEmployeeServiceBreakdown(row) as ServiceBreakdownRow);
    }

    if (data.details.length > 0 && data.details[0].serviceCategory) {
      return aggregateEmployeeServiceBreakdown(
        data.details.map((d) => ({
          empId: d.empId,
          empName: d.empName,
          proId: d.serviceId,
          serviceName: d.serviceName,
          serviceNameAr: d.serviceNameAr,
          lineTotal: d.lineTotal,
          serviceCategory: d.serviceCategory,
        })),
        EMPTY_SERVICE_CATALOG,
      ) as ServiceBreakdownRow[];
    }

    return [];
  }, [data]);

  const revenueTotals: RevenueTotals = useMemo(() => {
    if (!data) {
      return {
        totalGrossServiceRevenue: 0,
        totalAllocatedInvoiceDiscount: 0,
        totalActualInvoiceRevenue: 0,
        unattributedInvoiceRevenue: 0,
        treasuryComparableRevenue: 0,
      };
    }
    if (data.revenueTotals) return data.revenueTotals;
    return {
      totalGrossServiceRevenue: data.summary.totalGrossServiceRevenue ?? data.summary.totalAmount,
      totalAllocatedInvoiceDiscount: data.summary.totalAllocatedInvoiceDiscount ?? 0,
      totalActualInvoiceRevenue: data.summary.totalActualInvoiceRevenue ?? data.summary.totalAmount,
      unattributedInvoiceRevenue: data.summary.unattributedInvoiceRevenue ?? 0,
      treasuryComparableRevenue: data.summary.treasuryComparableRevenue ?? data.summary.totalAmount,
    };
  }, [data]);

  const breakdownTotals = useMemo(() => {
    const base = sumEmployeeServiceBreakdown(breakdownRows);
    const gross = breakdownRows.reduce((sum, row) => sum + (row.grossServiceRevenue ?? row.totalRevenue), 0);
    const discount = breakdownRows.reduce((sum, row) => sum + (row.allocatedInvoiceDiscount ?? 0), 0);
    const actual = breakdownRows.reduce((sum, row) => sum + (row.actualInvoiceRevenue ?? row.totalRevenue), 0);
    return { ...base, grossServiceRevenue: gross, allocatedInvoiceDiscount: discount, actualInvoiceRevenue: actual };
  }, [breakdownRows]);

  return (
    <div className="w-full min-w-0 md:p-3 space-y-4 md:space-y-6 max-w-[1600px] mx-auto" dir="rtl">
      <PageHeader
        title="تقرير خدمات الموظفين"
        description="تحليل الخدمات المنفذة لكل موظف خلال الفترة المحددة"
      >
        <Button
          variant="outline"
          onClick={() => data && exportCsv(data.employees, data.details, breakdownRows, data.revenueTotals ?? {
            totalGrossServiceRevenue: data.summary.totalGrossServiceRevenue ?? data.summary.totalAmount,
            totalAllocatedInvoiceDiscount: data.summary.totalAllocatedInvoiceDiscount ?? 0,
            totalActualInvoiceRevenue: data.summary.totalActualInvoiceRevenue ?? data.summary.totalAmount,
            unattributedInvoiceRevenue: data.summary.unattributedInvoiceRevenue ?? 0,
            treasuryComparableRevenue: data.summary.treasuryComparableRevenue ?? data.summary.totalAmount,
          }, fromDate, toDate)}
          disabled={!data || loading}
          className="border-border text-foreground hover:bg-surface-muted h-10 gap-2"
        >
          <Download className="w-4 h-4" />
          تصدير CSV
        </Button>
        <Button
          variant="outline"
          onClick={() => fetchReport(fromDate, toDate, employeeId)}
          disabled={loading}
          className="border-border text-foreground hover:bg-surface-muted h-10"
          aria-label="تحديث التقرير"
          title="تحديث"
        >
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
        </Button>
      </PageHeader>

      {/* ── Filters ── */}
      <div className="bg-card border border-border rounded-xl p-4">
        <div className="flex flex-wrap items-end gap-3">
          {/* From Date */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs text-muted-foreground font-medium">من تاريخ</label>
            <Input
              type="date"
              value={fromDate}
              onChange={e => setFromDate(e.target.value)}
              className="bg-muted border-border text-foreground h-10 w-44"
            />
          </div>

          {/* To Date */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs text-muted-foreground font-medium">إلى تاريخ</label>
            <Input
              type="date"
              value={toDate}
              onChange={e => setToDate(e.target.value)}
              className="bg-muted border-border text-foreground h-10 w-44"
            />
          </div>

          {/* Employee */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs text-muted-foreground font-medium">الموظف</label>
            <Select value={employeeId} onValueChange={setEmployeeId}>
              <SelectTrigger className="bg-muted border-border text-foreground h-10 w-52">
                <SelectValue placeholder="الكل" />
              </SelectTrigger>
              <SelectContent className="bg-card border-border">
                <SelectItem value="all" className="text-foreground text-sm">كل الموظفين</SelectItem>
                {empList.map(e => (
                  <SelectItem key={e.EmpID} value={String(e.EmpID)} className="text-foreground text-sm">
                    {e.EmpName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Quick Buttons */}
          <div className="flex items-center gap-2 mr-2 mt-5">
            <Button
              onClick={handleApply}
              disabled={loading}
              className="h-10 px-5 bg-primary hover:bg-primary-hover text-primary-foreground font-bold rounded-xl"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin ml-1" /> : <Search className="w-4 h-4 ml-1" />}
              عرض التقرير
            </Button>
            <Button
              variant="outline"
              onClick={handleReset}
              className="h-10 px-4 border-border text-foreground hover:bg-surface-muted rounded-xl"
            >
              إعادة ضبط
            </Button>
            <Button
              variant="ghost"
              onClick={() => { setFromDate(today); setToDate(today); fetchReport(today, today, employeeId); }}
              className="h-10 px-3 text-muted-foreground hover:text-foreground text-xs"
            >
              <Calendar className="w-3.5 h-3.5 ml-1" />
              اليوم
            </Button>
          </div>
        </div>
      </div>

      {/* ── Error State ── */}
      {error && (
        <div className="flex items-center gap-3 p-4 bg-destructive-soft border border-destructive/30 rounded-xl text-destructive">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span className="font-medium text-sm">{error}</span>
        </div>
      )}

      {/* ── Loading skeleton ── */}
      {loading && (
        <div className="flex items-center justify-center py-20">
          <div className="text-center">
            <Loader2 className="w-10 h-10 animate-spin mx-auto text-brand" />
            <p className="mt-3 text-muted-foreground text-sm">جاري تحميل التقرير...</p>
          </div>
        </div>
      )}

      {!loading && data && (
        <>
          {/* ── Revenue Summary Cards ── */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <KpiCard
              title="إجمالي الخدمات قبل الخصم"
              value={formatCurrency(revenueTotals.totalGrossServiceRevenue)}
              icon={<TrendingUp className="w-5 h-5" />}
              variant="default"
            />
            <KpiCard
              title="إجمالي خصومات الفواتير"
              value={formatCurrency(revenueTotals.totalAllocatedInvoiceDiscount)}
              icon={<Receipt className="w-5 h-5" />}
              variant="warning"
            />
            <KpiCard
              title="صافي إيراد الفواتير الفعلي"
              value={formatCurrency(revenueTotals.totalActualInvoiceRevenue)}
              subtitle={
                revenueTotals.unattributedInvoiceRevenue > 0
                  ? `غير منسوب: ${formatCurrency(revenueTotals.unattributedInvoiceRevenue)}`
                  : `مطابق للخزينة: ${formatCurrency(revenueTotals.treasuryComparableRevenue)}`
              }
              icon={<TrendingUp className="w-5 h-5" />}
              variant="success"
            />
          </div>

          {/* ── Summary Cards ── */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
            {/* قيمة الخدمات قبل الخصم is already the first card of the revenue row above. */}
            <KpiCard
              title="عدد الخدمات"
              value={data.summary.totalServices.toLocaleString('ar-EG-u-nu-latn')}
              icon={<Scissors className="w-5 h-5" />}
              variant="success"
            />
            <KpiCard
              title="عدد الفواتير"
              value={data.summary.totalInvoices.toLocaleString('ar-EG-u-nu-latn')}
              icon={<Receipt className="w-5 h-5" />}
              variant="default"
            />
            <KpiCard
              title="عدد الموظفين"
              value={data.summary.activeEmployees.toLocaleString('ar-EG-u-nu-latn')}
              icon={<Users className="w-5 h-5" />}
              variant="default"
            />
            <KpiCard
              title="أعلى موظف (قيمة)"
              value={data.summary.topEmployeeByAmount?.empName ?? '—'}
              subtitle={data.summary.topEmployeeByAmount
                ? formatCurrency(data.summary.topEmployeeByAmount.totalAmount ?? 0)
                : undefined}
              icon={<Award className="w-5 h-5" />}
              variant="warning"
              className="hidden md:block"
            />
            <KpiCard
              title="أعلى موظف (عدد)"
              value={data.summary.topEmployeeByServices?.empName ?? '—'}
              subtitle={data.summary.topEmployeeByServices
                ? `${data.summary.topEmployeeByServices.totalServices ?? 0} خدمة`
                : undefined}
              icon={<Star className="w-5 h-5" />}
              variant="warning"
              className="hidden md:block"
            />
          </div>

          {/* ── Service Category Breakdown ── */}
          {breakdownRows.length > 0 && (
            <div className="bg-card border border-border rounded-xl overflow-hidden">
              <div className="px-5 py-3 border-b border-border flex items-center justify-between">
                <h2 className="text-sm font-bold text-foreground">تفصيل شغل الصنايعية حسب نوع الخدمة</h2>
                <span className="text-xs text-muted-foreground">{breakdownRows.length} صنايعي</span>
              </div>
              <div className="min-w-0 max-w-full overflow-x-auto overscroll-x-contain">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="text-right p-3 text-muted-foreground font-semibold whitespace-nowrap">الصنايعي</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">شعر / شعر ودقن / دقن</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">الخدمات الأخرى</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">إجمالي قيمة الخدمات</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">الخصومات</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">الفعلي بعد الخصم</th>
                    </tr>
                  </thead>
                  <tbody>
                    {breakdownRows.map((row) => (
                      <tr
                        key={row.employeeId}
                        className="border-b border-border hover:bg-surface-muted transition-colors"
                      >
                        <td className="p-3 font-semibold text-foreground whitespace-nowrap">{row.employeeName}</td>
                        <td className="text-center p-3 font-bold text-success whitespace-nowrap">{formatCurrency(resolveBarberRevenue(row))}</td>
                        <td className="text-center p-3 text-foreground whitespace-nowrap">{formatCurrency(row.otherRevenue)}</td>
                        <td className="text-center p-3 text-foreground whitespace-nowrap">{formatCurrency(row.grossServiceRevenue ?? row.totalRevenue)}</td>
                        <td className="text-center p-3 text-warning whitespace-nowrap">-{formatCurrency(row.allocatedInvoiceDiscount ?? 0)}</td>
                        <td className="text-center p-3 font-bold text-success whitespace-nowrap">{formatCurrency(row.actualInvoiceRevenue ?? row.totalRevenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-card border-t-2 border-border">
                      <td className="px-3 py-3 font-bold text-foreground text-sm whitespace-nowrap">الإجمالي</td>
                      <td className="text-center px-3 py-3 font-bold text-brand whitespace-nowrap">{formatCurrency(breakdownTotals.barberRevenue)}</td>
                      <td className="text-center px-3 py-3 font-bold text-brand whitespace-nowrap">{formatCurrency(breakdownTotals.otherRevenue)}</td>
                      <td className="text-center px-3 py-3 font-bold text-foreground whitespace-nowrap">{formatCurrency(breakdownTotals.grossServiceRevenue)}</td>
                      <td className="text-center px-3 py-3 font-bold text-warning whitespace-nowrap">-{formatCurrency(breakdownTotals.allocatedInvoiceDiscount)}</td>
                      <td className="text-center px-3 py-3 font-bold text-success whitespace-nowrap">{formatCurrency(breakdownTotals.actualInvoiceRevenue)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          {/* ── Empty State ── */}
          {data.employees.length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <BarChart3 className="w-14 h-14 text-muted-foreground mb-4" />
              <p className="text-muted-foreground text-base font-medium">لا توجد بيانات في هذه الفترة</p>
              <p className="text-muted-foreground text-sm mt-1">جرّب تغيير نطاق التاريخ أو الموظف المحدد</p>
            </div>
          )}

          {/* ── Employee Summary Table ── */}
          {data.employees.length > 0 && (
            <div className="bg-card border border-border rounded-xl overflow-hidden">
              <div className="px-5 py-3 border-b border-border flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-bold text-foreground">ملخص الموظفين</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground ml-2">تصفية التفاصيل:</span>
                  {DETAIL_FILTER_CHIPS.map((chip) => (
                    <button
                      key={chip.value}
                      type="button"
                      onClick={() => setDetailCategoryFilter(chip.value)}
                      className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                        detailCategoryFilter === chip.value
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground hover:text-foreground hover:bg-surface-muted'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-muted-foreground">{data.employees.length} موظف</span>
              </div>

              <div className="min-w-0 max-w-full overflow-x-auto overscroll-x-contain">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="text-right p-3 text-muted-foreground font-semibold whitespace-nowrap">الموظف</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">عدد الخدمات</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">عدد الفواتير</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">قيمة الشغل قبل الخصم</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">خصومات الفواتير</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">الإيراد الفعلي</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">متوسط الخدمة</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">آخر عملية</th>
                      <th className="text-center p-3 text-muted-foreground font-semibold whitespace-nowrap">التفاصيل</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.employees.map((emp, idx) => {
                      const isExpanded = expandedEmp === emp.empId;
                      const details    = empDetails(emp.empId);
                      const isTop      = idx === 0;

                      return (
                        <>
                          <tr
                            key={emp.empId}
                            className={`border-b border-border hover:bg-surface-muted transition-colors ${isExpanded ? 'bg-brand-soft' : ''}`}
                          >
                            {/* Employee Name */}
                            <td className="p-3">
                              <div className="flex items-center gap-2.5">
                                <div className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold shrink-0 ${isTop ? 'bg-brand-soft text-brand' : 'bg-muted text-muted-foreground'}`}>
                                  {isTop ? '🥇' : emp.empName?.charAt(0)}
                                </div>
                                <div>
                                  <div className="font-semibold text-foreground text-sm">{emp.empName}</div>
                                  {isTop && (
                                    <div className="text-[10px] text-brand font-medium">الأفضل أداءً</div>
                                  )}
                                </div>
                              </div>
                            </td>

                            {/* Services Count */}
                            <td className="text-center p-3">
                              <span className="text-foreground font-bold">{emp.servicesCount.toLocaleString('ar-EG-u-nu-latn')}</span>
                            </td>

                            {/* Invoices Count */}
                            <td className="text-center p-3">
                              <span className="text-foreground">{emp.invoicesCount.toLocaleString('ar-EG-u-nu-latn')}</span>
                            </td>

                            {/* Gross before invoice discount */}
                            <td className="text-center p-3">
                              <span className={`font-bold ${isTop ? 'text-foreground' : 'text-foreground'}`}>
                                {formatCurrency(emp.grossServiceRevenue ?? emp.totalAmount)}
                              </span>
                            </td>

                            {/* Invoice discounts */}
                            <td className="text-center p-3">
                              <span className="font-bold text-warning">
                                -{formatCurrency(emp.allocatedInvoiceDiscount ?? 0)}
                              </span>
                            </td>

                            {/* Actual revenue */}
                            <td className="text-center p-3">
                              <span className={`font-bold ${isTop ? 'text-success' : 'text-success'}`}>
                                {formatCurrency(emp.actualInvoiceRevenue ?? emp.totalAmount)}
                              </span>
                            </td>

                            {/* Avg Service */}
                            <td className="text-center p-3">
                              <span className="text-foreground text-xs">{formatCurrency(emp.avgServiceValue)}</span>
                            </td>

                            {/* Last Op Date */}
                            <td className="text-center p-3">
                              <span className="text-muted-foreground text-xs">{formatDate(emp.lastOperationDate)}</span>
                            </td>

                            {/* Toggle Details */}
                            <td className="text-center p-3">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setExpandedEmp(isExpanded ? null : emp.empId)}
                                className={`h-8 px-3 text-xs gap-1 ${isExpanded ? 'text-brand bg-brand-soft' : 'text-muted-foreground hover:text-foreground'}`}
                              >
                                {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                {isExpanded ? 'إخفاء' : 'التفاصيل'}
                              </Button>
                            </td>
                          </tr>

                          {/* ── Expanded Details Sub-Table ── */}
                          {isExpanded && (
                            <tr key={`details-${emp.empId}`} className="bg-background">
                              <td colSpan={9} className="p-0">
                                <div className="border-t border-brand/20 px-4 pb-4 pt-3">
                                  <div className="text-xs font-bold text-brand mb-2 flex items-center gap-1.5">
                                    <Scissors className="w-3.5 h-3.5" />
                                    تفاصيل خدمات {emp.empName} ({details.length} خدمة)
                                  </div>
                                  {details.length === 0 ? (
                                    <p className="text-muted-foreground text-xs py-2">
                                      {detailCategoryFilter === 'all'
                                        ? 'لا توجد تفاصيل'
                                        : 'لا توجد خدمات في هذا التصنيف'}
                                    </p>
                                  ) : (
                                    <div className="overflow-x-auto rounded-lg border border-border">
                                      <table className="w-full text-xs border-collapse">
                                        <thead>
                                          <tr className="bg-card border-b border-border">
                                            <th className="text-right px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">التاريخ</th>
                                            <th className="text-right px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">الوقت</th>
                                            <th className="text-right px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">رقم الفاتورة</th>
                                            <th className="text-right px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">اسم الخدمة</th>
                                            <th className="text-center px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">الكمية</th>
                                            <th className="text-center px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">قيمة الخدمة قبل خصم الفاتورة</th>
                                            <th className="text-center px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">نصيب خصم الفاتورة</th>
                                            <th className="text-center px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">الفعلي بعد الخصم</th>
                                            <th className="text-center px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">إجمالي الفاتورة</th>
                                            <th className="text-right px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">موظفون آخرون</th>
                                            <th className="text-right px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">العميل</th>
                                            <th className="text-right px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">ملاحظات</th>
                                            <th className="text-center px-3 py-2 text-muted-foreground font-semibold whitespace-nowrap">إجراءات</th>
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {details.map((d, di) => (
                                            <tr
                                              key={`${d.invoiceId}-${d.serviceId}-${di}`}
                                              className="border-b border-border hover:bg-surface-muted transition-colors"
                                            >
                                              <td className="px-3 py-2 text-foreground whitespace-nowrap">{formatDate(d.operationDate)}</td>
                                              <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{d.operationTime || '—'}</td>
                                              <td className="px-3 py-2">
                                                <span className="bg-muted text-foreground px-1.5 py-0.5 rounded text-[11px] font-mono">
                                                  #{d.invoiceId}
                                                </span>
                                                <span className="text-muted-foreground text-[10px] mr-1">{d.invoiceType}</span>
                                              </td>
                                              <td className="px-3 py-2 text-foreground font-medium whitespace-nowrap">{d.serviceName || '—'}</td>
                                              <td className="px-3 py-2 text-center text-foreground">{d.qty}</td>
                                              <td className="px-3 py-2 text-center text-foreground whitespace-nowrap">
                                                {formatCurrency(d.grossServiceValue ?? d.lineTotal)}
                                              </td>
                                              <td className="px-3 py-2 text-center">
                                                {(d.allocatedInvoiceDiscount ?? 0) > 0 ? (
                                                  <span className="text-warning">-{formatCurrency(d.allocatedInvoiceDiscount ?? 0)}</span>
                                                ) : (
                                                  <span className="text-muted-foreground">—</span>
                                                )}
                                              </td>
                                              <td className="px-3 py-2 text-center font-bold text-success whitespace-nowrap">
                                                {formatCurrency(d.actualInvoiceRevenue ?? d.lineTotal)}
                                              </td>
                                              <td className="px-3 py-2 text-center text-foreground whitespace-nowrap">
                                                {formatCurrency(d.invoiceGrandTotal ?? 0)}
                                              </td>
                                              <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">
                                                {(d.otherEmployeesOnInvoice ?? []).length > 0
                                                  ? (d.otherEmployeesOnInvoice ?? []).map((e) => e.empName).join('، ')
                                                  : '—'}
                                              </td>
                                              <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{d.clientName || '—'}</td>
                                              <td className="px-3 py-2 text-muted-foreground max-w-[150px] truncate">{d.notes || '—'}</td>
                                              <td className="px-3 py-2 text-center">
                                                <button
                                                  onClick={() => openReassignModal(d)}
                                                  className="p-1.5 rounded-lg hover:bg-brand/20 text-muted-foreground hover:text-brand transition-colors" 
                                                  title="نقل لموظف آخر"
                                                >
                                                  <Edit2 className="w-3.5 h-3.5" />
                                                </button>
                                              </td>
                                            </tr>
                                          ))}
                                        </tbody>
                                        <tfoot>
                                          <tr className="bg-card border-t border-border">
                                            <td colSpan={5} className="px-3 py-2 text-left text-muted-foreground text-xs font-semibold">
                                              {detailCategoryFilter === 'all' ? 'الإجمالي' : 'إجمالي المعروض'}
                                            </td>
                                            <td className="px-3 py-2 text-center text-foreground font-bold whitespace-nowrap">
                                              {formatCurrency(details.reduce((sum, d) => sum + (d.grossServiceValue ?? d.lineTotal), 0))}
                                            </td>
                                            <td className="px-3 py-2 text-center text-warning font-bold whitespace-nowrap">
                                              -{formatCurrency(details.reduce((sum, d) => sum + (d.allocatedInvoiceDiscount ?? 0), 0))}
                                            </td>
                                            <td className="px-3 py-2 text-center font-bold text-success whitespace-nowrap">
                                              {formatCurrency(details.reduce((sum, d) => sum + (d.actualInvoiceRevenue ?? d.lineTotal), 0))}
                                            </td>
                                            <td colSpan={4} />
                                          </tr>
                                        </tfoot>
                                      </table>
                                    </div>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </>
                      );
                    })}
                  </tbody>

                  {/* Table Footer — Grand Total */}
                  <tfoot>
                    <tr className="bg-card border-t-2 border-border">
                      <td className="px-3 py-3 font-bold text-foreground text-sm">الإجمالي الكلي</td>
                      <td className="text-center px-3 py-3 font-bold text-foreground">
                        {data.summary.totalServices.toLocaleString('ar-EG-u-nu-latn')}
                      </td>
                      <td className="text-center px-3 py-3 font-bold text-foreground">
                        {data.summary.totalInvoices.toLocaleString('ar-EG-u-nu-latn')}
                      </td>
                      <td className="text-center px-3 py-3 font-bold text-foreground whitespace-nowrap">
                        {formatCurrency(data.employees.reduce((sum, e) => sum + (e.grossServiceRevenue ?? e.totalAmount), 0))}
                      </td>
                      <td className="text-center px-3 py-3 font-bold text-warning whitespace-nowrap">
                        -{formatCurrency(data.employees.reduce((sum, e) => sum + (e.allocatedInvoiceDiscount ?? 0), 0))}
                      </td>
                      <td className="text-center px-3 py-3 font-bold text-success text-base whitespace-nowrap">
                        {formatCurrency(data.employees.reduce((sum, e) => sum + (e.actualInvoiceRevenue ?? e.totalAmount), 0))}
                      </td>
                      <td colSpan={3} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
        </>
      )}
      {/* ═══ Reassign Modal ═══ */}
      {reassignTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={() => !reassignLoading && setReassignTarget(null)}>
          <div
            className="bg-card border border-border rounded-2xl w-full max-w-md mx-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-brand-soft rounded-xl">
                  <ArrowLeftRight className="w-5 h-5 text-brand" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-foreground">نقل فاتورة لموظف آخر</h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5">فاتورة #{reassignTarget.invoiceId}</p>
                </div>
              </div>
              <button
                onClick={() => !reassignLoading && setReassignTarget(null)}
                className="p-1.5 rounded-lg hover:bg-surface-muted text-muted-foreground hover:text-foreground transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="px-5 py-4 space-y-4">
              {/* Current info */}
              <div className="bg-muted rounded-xl p-3 space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">الموظف الحالي</span>
                  <span className="text-foreground font-semibold">{reassignTarget.empName}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">الخدمة</span>
                  <span className="text-foreground">{reassignTarget.serviceName || '—'}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">القيمة</span>
                  <span className="text-success font-bold">{formatCurrency(reassignTarget.lineTotal)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">التاريخ</span>
                  <span className="text-foreground">{formatDate(reassignTarget.operationDate)}</span>
                </div>
              </div>

              {/* New employee select */}
              <div>
                <label className="block text-xs text-muted-foreground font-medium mb-1.5">نقل إلى موظف</label>
                <select
                  value={reassignNewEmpId}
                  onChange={(e) => { setReassignNewEmpId(e.target.value); setReassignError(''); }}
                  className="w-full bg-muted border border-border text-foreground rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-brand/50 transition-colors"
                >
                  <option value="">اختر الموظف الجديد...</option>
                  {empList
                    .filter(e => e.EmpID !== reassignTarget.empId)
                    .map(e => (
                      <option key={e.EmpID} value={e.EmpID}>{e.EmpName}</option>
                    ))
                  }
                </select>
              </div>

              {/* Error */}
              {reassignError && (
                <div className="flex items-center gap-2 text-xs text-destructive bg-destructive-soft rounded-lg p-2.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  {reassignError}
                </div>
              )}

              {/* Success */}
              {reassignSuccess && (
                <div className="flex items-center gap-2 text-xs text-success bg-success-soft rounded-lg p-2.5">
                  <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                  {reassignSuccess}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center gap-2 px-5 py-4 border-t border-border">
              <Button
                onClick={handleReassign}
                disabled={!reassignNewEmpId || reassignLoading || !!reassignSuccess}
                className="flex-1 bg-primary hover:bg-primary-hover text-primary-foreground font-bold rounded-xl h-10 gap-2"
              >
                {reassignLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ArrowLeftRight className="w-4 h-4" />
                )}
                نقل الفاتورة
              </Button>
              <Button
                variant="outline"
                onClick={() => setReassignTarget(null)}
                disabled={reassignLoading}
                className="border-border text-foreground hover:bg-surface-muted rounded-xl h-10"
              >
                إلغاء
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
