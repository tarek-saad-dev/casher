'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  BarChart3,
  Beaker,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Filter,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import KpiCard from '@/components/shared/KpiCard';
import { AdminKpiTableSkeleton } from '@/components/shared/AdminPageSkeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type {
  CashMoveClassification,
  ClassificationAuditSummary,
  ClassificationConfidence,
  PnlImpact,
} from '@/lib/accounting/cashMoveClassification';
import type { CashMoveClassificationAuditMeta } from '@/lib/accounting/cashMoveClassificationAudit';
import {
  RISK_TYPE_LABELS,
  assignLabBucket,
  buildEmployeePayrollGroups,
  buildLabBuckets,
  computeLabKpis,
  computePnlSimulation,
  computeReadiness,
  dedupeRows,
  downloadCsv,
  getRiskTypes,
  isPayrollMissingEmployee,
  isRiskyRow,
  type LabBucketStats,
  type RiskType,
} from '@/lib/accounting/classificationLabMetrics';

interface AuditResponse {
  summary: ClassificationAuditSummary;
  rows: CashMoveClassification[];
  needsReviewRows?: CashMoveClassification[];
  meta: CashMoveClassificationAuditMeta;
  params: { dateFrom?: string; dateTo?: string };
}

const FETCH_LIMIT_OPTIONS = [500, 1000, 2000, 5000];
const ANALYSIS_ROW_CAP = 15000;
const RISK_PAGE_SIZE = 25;

const CONFIDENCE_LABELS: Record<ClassificationConfidence, string> = {
  high: 'مرتفع',
  medium: 'متوسط',
  low: 'منخفض',
};

const PNL_LABELS: Record<PnlImpact | 'mixed', string> = {
  revenue: 'إيراد',
  expense: 'مصروف',
  contra_expense: 'معاكس',
  none: 'بدون أثر',
  mixed: 'متعدد',
};

function formatMoney(n: number) {
  return n.toLocaleString('ar-EG-u-nu-latn', { maximumFractionDigits: 2 });
}

function FlowBadge({ value, variant = 'group' }: { value: string; variant?: 'group' | 'kind' | 'pnl' }) {
  const styles = {
    group: 'bg-info-soft text-info border-info/20',
    kind: 'bg-brand-soft text-brand border-brand/20',
    pnl: 'bg-warning-soft text-warning border-warning/20',
  };
  return (
    <Badge variant="outline" className={cn('font-mono text-[10px]', styles[variant])}>
      {value}
    </Badge>
  );
}

function ConfidenceBadge({ c }: { c: ClassificationConfidence }) {
  const map = {
    high: 'bg-success-soft text-success border-success/20',
    medium: 'bg-warning-soft text-warning border-warning/20',
    low: 'bg-destructive-soft text-destructive border-destructive/20',
  };
  return (
    <Badge variant="outline" className={cn('text-[10px]', map[c])}>
      {CONFIDENCE_LABELS[c]}
    </Badge>
  );
}

function BucketCard({ bucket }: { bucket: LabBucketStats }) {
  const colorMap: Record<string, string> = {
    emerald: 'border-success/20 bg-success-soft',
    orange: 'border-chart-3/30 bg-chart-3/10',
    violet: 'border-brand/20 bg-brand-soft',
    amber: 'border-warning/20 bg-warning-soft',
    cyan: 'border-info/20 bg-info-soft',
    zinc: 'border-border/30 bg-muted/30',
    blue: 'border-chart-4/30 bg-chart-4/10',
    rose: 'border-destructive/20 bg-destructive-soft',
  };

  return (
    <div className={cn('rounded-xl border p-3', colorMap[bucket.color] ?? colorMap.zinc)}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <h4 className="text-sm font-medium text-foreground leading-snug">{bucket.label}</h4>
        <FlowBadge
          value={PNL_LABELS[bucket.pnlImpact] ?? bucket.pnlImpact}
          variant="pnl"
        />
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div>
          <p className="text-muted-foreground">صفوف</p>
          <p className="font-semibold text-foreground">{bucket.count}</p>
        </div>
        <div>
          <p className="text-muted-foreground">مبلغ</p>
          <p className="font-semibold text-foreground">{formatMoney(bucket.totalAmount)}</p>
        </div>
        <div>
          <p className="text-muted-foreground">مراجعة</p>
          <p className={cn('font-semibold', bucket.needsReviewCount > 0 ? 'text-warning' : 'text-muted-foreground')}>
            {bucket.needsReviewCount}
          </p>
        </div>
        <div>
          <p className="text-muted-foreground">ثقة</p>
          <p className="text-[10px] text-muted-foreground">
            {bucket.confidence.high}ع / {bucket.confidence.medium}م / {bucket.confidence.low}ض
          </p>
        </div>
      </div>
    </div>
  );
}

function DetailDrawer({
  row,
  open,
  onClose,
}: {
  row: CashMoveClassification | null;
  open: boolean;
  onClose: () => void;
}) {
  if (!row) return null;
  const risks = getRiskTypes(row);

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        className="fixed inset-y-0 left-0 right-auto h-full w-full max-w-md translate-x-0 translate-y-0 rounded-none max-h-none sm:max-w-md data-open:slide-in-from-left"
        showCloseButton
      >
        <DialogHeader>
          <DialogTitle className="text-right">حركة #{row.cashMoveId}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[calc(100vh-8rem)] space-y-4 overflow-y-auto text-sm">
          <section className="space-y-2 rounded-lg bg-card/60 p-3">
            <h4 className="text-xs font-medium text-muted-foreground">البيانات الأصلية</h4>
            <dl className="grid grid-cols-2 gap-2 text-xs">
              <div><dt className="text-muted-foreground">التاريخ</dt><dd>{row.invDate}</dd></div>
              <div><dt className="text-muted-foreground">المبلغ</dt><dd className="font-mono">{formatMoney(row.amount)}</dd></div>
              <div><dt className="text-muted-foreground">الاتجاه</dt><dd>{row.inOut === 'in' ? 'وارد' : 'صادر'}</dd></div>
              <div><dt className="text-muted-foreground">النوع</dt><dd>{row.invType}</dd></div>
              <div className="col-span-2"><dt className="text-muted-foreground">الفئة</dt><dd>{row.categoryName || '—'}</dd></div>
              <div className="col-span-2"><dt className="text-muted-foreground">ملاحظات</dt><dd className="text-muted-foreground">{row.notes || '—'}</dd></div>
            </dl>
          </section>

          {row.linkedPayrollTxn && (
            <section className="space-y-1 rounded-lg border border-brand/20 bg-brand-soft p-3 text-xs">
              <h4 className="font-medium text-brand">ربط المرتبات</h4>
              <p>{row.linkedPayrollTxn.source} #{row.linkedPayrollTxn.id}</p>
              <p>{row.linkedPayrollTxn.empName || `موظف #${row.linkedPayrollTxn.empId}`}</p>
              {row.linkedPayrollTxn.txnType && <p>نوع: {row.linkedPayrollTxn.txnType}</p>}
            </section>
          )}

          <section className="space-y-2 rounded-lg bg-card/60 p-3">
            <h4 className="text-xs font-medium text-muted-foreground">التصنيف المقترح</h4>
            <div className="flex flex-wrap gap-1">
              <FlowBadge value={row.suggestedFlowGroup} />
              <FlowBadge value={row.suggestedFlowKind} variant="kind" />
              <FlowBadge value={row.suggestedPnlImpact} variant="pnl" />
              <ConfidenceBadge c={row.confidence} />
            </div>
            <p className="text-xs text-muted-foreground">
              مصدر القاعدة: <span className="font-mono text-info">{row.matchedRuleSource}</span>
              {row.matchedRuleId != null && ` #${row.matchedRuleId}`}
              {row.matchedKeyword && ` · "${row.matchedKeyword}"`}
            </p>
            <p className="text-xs text-muted-foreground">الطرف: {row.suggestedPartyType}</p>
            <p className="text-xs text-muted-foreground">موظف: {row.suggestedEmpId ? `#${row.suggestedEmpId}` : '—'}</p>
            {row.fromAdminMapping && (
              <Link href="/admin/accounting/classification-settings" className="text-xs text-warning underline">
                إدارة التعيين
              </Link>
            )}
            {!row.suggestedEmpId && (row.suggestedFlowGroup === 'payroll' || row.suggestedFlowGroup === 'employee_advance') && (
              <Link href="/admin/accounting/classification-settings" className="block text-xs text-destructive underline">
                إضافة اسم مستعار للموظف
              </Link>
            )}
          </section>

          <section className="rounded-lg border border-border/50 p-3 text-xs">
            <h4 className="mb-1 font-medium text-muted-foreground">سبب التصنيف</h4>
            <p className="text-foreground">{row.reason}</p>
          </section>

          {risks.length > 0 && (
            <section className="rounded-lg border border-destructive/20 bg-destructive-soft p-3">
              <h4 className="mb-2 text-xs font-medium text-destructive">علامات الخطر</h4>
              <div className="flex flex-wrap gap-1">
                {risks.map((r) => (
                  <Badge key={r} variant="outline" className="border-destructive/30 text-[10px] text-destructive">
                    {RISK_TYPE_LABELS[r]}
                  </Badge>
                ))}
              </div>
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function ClassificationLabPage() {
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [fetchLimit, setFetchLimit] = useState(2000);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [summary, setSummary] = useState<ClassificationAuditSummary | null>(null);
  const [meta, setMeta] = useState<CashMoveClassificationAuditMeta | null>(null);
  const [analysisRows, setAnalysisRows] = useState<CashMoveClassification[]>([]);
  const [rowsPartial, setRowsPartial] = useState(false);

  const [selectedRow, setSelectedRow] = useState<CashMoveClassification | null>(null);
  const [riskPage, setRiskPage] = useState(1);

  const [riskTypeFilter, setRiskTypeFilter] = useState<string>('all');
  const [flowGroupFilter, setFlowGroupFilter] = useState<string>('all');
  const [flowKindFilter, setFlowKindFilter] = useState<string>('all');
  const [pnlFilter, setPnlFilter] = useState<string>('all');
  const [confidenceFilter, setConfidenceFilter] = useState<string>('all');
  const [employeeFilter, setEmployeeFilter] = useState<string>('all');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const base = new URLSearchParams();
      if (dateFrom) base.set('dateFrom', dateFrom);
      if (dateTo) base.set('dateTo', dateTo);
      base.set('limit', String(fetchLimit));
      base.set('offset', '0');
      base.set('includeNeedsReviewRows', 'true');

      const firstRes = await fetch(`/api/admin/audit/cash-move-classification?${base}`);
      const first: AuditResponse = await firstRes.json();
      if (!firstRes.ok) throw new Error((first as { error?: string }).error || 'فشل التحميل');

      let collected = [...first.rows];
      const total = first.meta.totalMatchingRows;

      for (
        let offset = fetchLimit;
        offset < total && offset < ANALYSIS_ROW_CAP;
        offset += fetchLimit
      ) {
        const batchParams = new URLSearchParams(base);
        batchParams.set('offset', String(offset));
        batchParams.delete('includeNeedsReviewRows');
        const batchRes = await fetch(`/api/admin/audit/cash-move-classification?${batchParams}`);
        const batch: AuditResponse = await batchRes.json();
        if (!batchRes.ok) break;
        collected.push(...batch.rows);
      }

      const merged = dedupeRows([
        ...collected,
        ...(first.needsReviewRows ?? []),
      ]);

      setSummary(first.summary);
      setMeta(first.meta);
      setAnalysisRows(merged);
      setRowsPartial(total > ANALYSIS_ROW_CAP || merged.length < total);
      setRiskPage(1);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'خطأ غير معروف');
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, fetchLimit]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const readiness = useMemo(
    () => (summary ? computeReadiness(analysisRows, summary) : null),
    [analysisRows, summary],
  );

  const kpis = useMemo(
    () => (summary ? computeLabKpis(analysisRows, summary) : null),
    [analysisRows, summary],
  );

  const buckets = useMemo(() => buildLabBuckets(analysisRows), [analysisRows]);
  const pnlSim = useMemo(() => computePnlSimulation(analysisRows), [analysisRows]);
  const employeeGroups = useMemo(() => buildEmployeePayrollGroups(analysisRows), [analysisRows]);

  const riskyRows = useMemo(
    () => analysisRows.filter(isRiskyRow),
    [analysisRows],
  );

  const filteredRiskRows = useMemo(() => {
    return riskyRows.filter((row) => {
      if (riskTypeFilter !== 'all' && !getRiskTypes(row).includes(riskTypeFilter as RiskType)) {
        return false;
      }
      if (flowGroupFilter !== 'all' && row.suggestedFlowGroup !== flowGroupFilter) return false;
      if (flowKindFilter !== 'all' && row.suggestedFlowKind !== flowKindFilter) return false;
      if (pnlFilter !== 'all' && row.suggestedPnlImpact !== pnlFilter) return false;
      if (confidenceFilter !== 'all' && row.confidence !== confidenceFilter) return false;
      if (employeeFilter === 'has' && !row.suggestedEmpId) return false;
      if (employeeFilter === 'missing' && row.suggestedEmpId) return false;
      return true;
    });
  }, [
    riskyRows,
    riskTypeFilter,
    flowGroupFilter,
    flowKindFilter,
    pnlFilter,
    confidenceFilter,
    employeeFilter,
  ]);

  const riskTotalPages = Math.max(1, Math.ceil(filteredRiskRows.length / RISK_PAGE_SIZE));
  const riskPageRows = filteredRiskRows.slice(
    (riskPage - 1) * RISK_PAGE_SIZE,
    riskPage * RISK_PAGE_SIZE,
  );

  const flowGroupOptions = useMemo(() => {
    const s = new Set(analysisRows.map((r) => r.suggestedFlowGroup));
    return [...s].sort();
  }, [analysisRows]);

  const flowKindOptions = useMemo(() => {
    const s = new Set(analysisRows.map((r) => r.suggestedFlowKind));
    return [...s].sort();
  }, [analysisRows]);

  const readinessColor =
    readiness?.status === 'ready'
      ? 'border-success/30 bg-success-soft'
      : readiness?.status === 'needs_cleanup'
        ? 'border-warning/30 bg-warning-soft'
        : 'border-destructive/30 bg-destructive-soft';

  const readinessTextColor =
    readiness?.status === 'ready'
      ? 'text-success'
      : readiness?.status === 'needs_cleanup'
        ? 'text-warning'
        : 'text-destructive';

  const exportNeedsReview = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);
      params.set('includeNeedsReviewRows', 'true');
      params.set('limit', '1');
      params.set('offset', '0');
      const res = await fetch(`/api/admin/audit/cash-move-classification?${params}`);
      const data: AuditResponse = await res.json();
      if (!res.ok) throw new Error((data as { error?: string }).error);
      const rows = data.needsReviewRows ?? [];
      if (!rows.length) {
        setError('لا توجد صفوف تحتاج مراجعة');
        return;
      }
      downloadCsv(`classification-lab-needs-review-${dateFrom || 'all'}.csv`, rows);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'فشل التصدير');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="min-h-full bg-background p-4 md:p-6" dir="rtl">
      <PageHeader
        title="معمل التصنيف المحاسبي"
        description="مراجعة آمنة لحركات الخزنة قبل تطبيق الهيكلة الجديدة"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="border-info/30 bg-info-soft text-info text-xs">
            قراءة فقط
          </Badge>
          <Link href="/admin/accounting/classification-settings">
            <Button variant="outline" size="sm" className="border-border text-foreground">
              <Settings2 className="ml-2 h-4 w-4" />الإعدادات
            </Button>
          </Link>
          <Button variant="outline" size="sm" disabled={!filteredRiskRows.length} onClick={() => downloadCsv(`classification-lab-risky.csv`, filteredRiskRows)} className="border-border text-foreground">
            <FileSpreadsheet className="ml-2 h-4 w-4" />تصدير الخطر
          </Button>
          <Button variant="outline" size="sm" disabled={exporting} onClick={exportNeedsReview} className="border-border text-foreground">
            {exporting ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <FileSpreadsheet className="ml-2 h-4 w-4" />}
            تصدير المراجعة
          </Button>
          <Button variant="outline" size="sm" disabled={!riskPageRows.length} onClick={() => downloadCsv(`classification-lab-visible.csv`, riskPageRows)} className="border-border text-foreground">
            <FileSpreadsheet className="ml-2 h-4 w-4" />تصدير الظاهر
          </Button>
          <Button variant="outline" size="sm" onClick={loadData} disabled={loading} className="border-border text-foreground">
            <RefreshCw className={cn('ml-2 h-4 w-4', loading && 'animate-spin')} />تحديث
          </Button>
        </div>
      </PageHeader>

      {error && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-destructive/20 bg-destructive-soft p-3 text-sm text-destructive">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span className="flex-1">{error}</span>
          <Button variant="ghost" size="sm" onClick={() => setError(null)}><X className="h-4 w-4" /></Button>
        </div>
      )}

      {/* Filters */}
      <div className="mb-5 rounded-xl border border-border/50 bg-card/50 p-4">
        <div className="mb-3 flex items-center gap-2 text-muted-foreground">
          <Filter className="h-4 w-4" />
          <span className="text-sm font-medium">نطاق المراجعة</span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="border-border bg-card text-foreground" />
          <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="border-border bg-card text-foreground" />
          <Select value={String(fetchLimit)} onValueChange={(v) => setFetchLimit(parseInt(v, 10))}>
            <SelectTrigger className="border-border bg-card text-foreground"><SelectValue /></SelectTrigger>
            <SelectContent className="bg-card border-border">
              {FETCH_LIMIT_OPTIONS.map((n) => (
                <SelectItem key={n} value={String(n)} className="text-foreground">دفعة {n} صف</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button onClick={loadData} className="bg-warning text-warning-foreground hover:bg-warning/90">تطبيق</Button>
          <Button variant="outline" onClick={() => { setDateFrom(''); setDateTo(''); }} className="border-border text-foreground">مسح</Button>
        </div>
        {meta && (
          <p className="mt-2 text-xs text-muted-foreground">
            {meta.totalMatchingRows.toLocaleString('ar-EG-u-nu-latn')} حركة مطابقة
            {rowsPartial && ` · تحليل الصفوف على ${analysisRows.length.toLocaleString('ar-EG-u-nu-latn')} صف (عينة)`}
          </p>
        )}
      </div>

      {loading && !summary ? (
        <AdminKpiTableSkeleton kpis={8} rows={6} label="جاري تحميل تحليل التصنيف…" />
      ) : summary && readiness && kpis ? (
        <div className="space-y-6">
          {/* Readiness */}
          <div className={cn('rounded-xl border p-5', readinessColor)}>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Beaker className={cn('h-8 w-8', readinessTextColor)} />
                <div>
                  <p className="text-xs text-muted-foreground">جاهزية TblCashMoveClassification</p>
                  <p className={cn('text-2xl font-bold', readinessTextColor)}>{readiness.statusLabel}</p>
                </div>
              </div>
              <div className="text-left">
                <p className={cn('text-4xl font-bold tabular-nums', readinessTextColor)}>{readiness.score}</p>
                <p className="text-xs text-muted-foreground">من 100</p>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <span className="text-muted-foreground">مراجعة: −{readiness.deductions.needsReviewPct.toFixed(1)}%</span>
              <span className="text-muted-foreground">ثقة منخفضة: −{readiness.deductions.lowConfidencePct.toFixed(1)}%</span>
              <span className="text-muted-foreground">غير مصنف: −{readiness.deductions.unclassifiedPct.toFixed(1)}%</span>
              <span className="text-muted-foreground">مرتب بدون موظف: −{readiness.deductions.payrollMissingEmployeePct.toFixed(1)}%</span>
            </div>
          </div>

          {/* KPIs */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
            <KpiCard title="إجمالي الصفوف" value={kpis.totalRows.toLocaleString('ar-EG-u-nu-latn')} variant="info" icon={<BarChart3 className="h-5 w-5" />} />
            <KpiCard title="إجمالي المبلغ" value={`${formatMoney(kpis.totalAmount)} ج.م`} variant="primary" />
            <KpiCard title="يحتاج مراجعة" value={kpis.needsReviewCount} subtitle={`${kpis.needsReviewPct.toFixed(1)}%`} variant="warning" icon={<AlertTriangle className="h-5 w-5" />} />
            <KpiCard title="ثقة منخفضة" value={kpis.lowConfidenceCount} variant="danger" />
            <KpiCard title="غير مصنف" value={kpis.unclassifiedCount} variant="danger" />
            <KpiCard title="مرتب بدون موظف" value={kpis.payrollMissingEmployeeCount} variant="warning" icon={<Users className="h-5 w-5" />} />
            <KpiCard title="تحويلات داخلية" value={`${formatMoney(kpis.internalTransfersTotal)}`} variant="default" />
            <KpiCard title="يؤثر على الأرباح" value={`${formatMoney(kpis.pnlImpactingAmount)}`} variant="success" />
            <KpiCard title="حركة نقدية فقط" value={`${formatMoney(kpis.nonPnlAmount)}`} variant="default" />
          </div>

          {/* Buckets */}
          <section>
            <h2 className="mb-3 text-sm font-medium text-muted-foreground">سلال التصنيف المحاسبي</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {buckets.map((b) => (
                <BucketCard key={b.key} bucket={b} />
              ))}
            </div>
          </section>

          {/* PnL Simulation */}
          <section className="rounded-xl border border-border/50 bg-card/40 p-4">
            <h2 className="mb-1 text-sm font-medium text-foreground">محاكاة الأثر على الأرباح</h2>
            <p className="mb-4 text-xs text-muted-foreground">ليس كل وارد نقدي = إيراد · وليس كل صادر نقدي = مصروف</p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
              {[
                { label: 'وارد نقدي', value: pnlSim.cashIn, icon: ArrowDownLeft, color: 'text-success' },
                { label: 'صادر نقدي', value: pnlSim.cashOut, icon: ArrowUpRight, color: 'text-destructive' },
                { label: 'إيراد محاسبي', value: pnlSim.revenue, color: 'text-success' },
                { label: 'مصروف محاسبي', value: pnlSim.expense, color: 'text-destructive' },
                { label: 'مصروف معاكس', value: pnlSim.contraExpense, color: 'text-warning' },
                { label: 'بدون أثر أرباح', value: pnlSim.noPnlImpact, color: 'text-muted-foreground' },
                { label: 'غير معروف', value: pnlSim.unknown, color: 'text-destructive' },
              ].map((item) => (
                <div key={item.label} className="rounded-lg bg-background/50 p-3 text-center">
                  <p className="text-[10px] text-muted-foreground">{item.label}</p>
                  <p className={cn('mt-1 text-sm font-semibold tabular-nums', item.color)}>
                    {formatMoney(item.value)}
                  </p>
                </div>
              ))}
            </div>
          </section>

          {/* Risk Queue */}
          <section className="rounded-xl border border-destructive/10 bg-card/30 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-destructive">قائمة المخاطر ({riskyRows.length})</h2>
              <Badge variant="outline" className="text-[10px] border-border text-muted-foreground">انقر صفاً للتفاصيل</Badge>
            </div>
            <div className="mb-3 grid grid-cols-2 gap-2 lg:grid-cols-6">
              <Select value={riskTypeFilter} onValueChange={(v) => { setRiskTypeFilter(v); setRiskPage(1); }}>
                <SelectTrigger className="h-8 border-border bg-card text-xs text-foreground"><SelectValue placeholder="نوع الخطر" /></SelectTrigger>
                <SelectContent className="bg-card border-border">
                  <SelectItem value="all" className="text-foreground">كل المخاطر</SelectItem>
                  {(Object.keys(RISK_TYPE_LABELS) as RiskType[]).map((k) => (
                    <SelectItem key={k} value={k} className="text-foreground">{RISK_TYPE_LABELS[k]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={flowGroupFilter} onValueChange={(v) => { setFlowGroupFilter(v); setRiskPage(1); }}>
                <SelectTrigger className="h-8 border-border bg-card text-xs text-foreground"><SelectValue placeholder="Flow Group" /></SelectTrigger>
                <SelectContent className="bg-card border-border">
                  <SelectItem value="all" className="text-foreground">الكل</SelectItem>
                  {flowGroupOptions.map((g) => <SelectItem key={g} value={g} className="text-foreground font-mono">{g}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={flowKindFilter} onValueChange={(v) => { setFlowKindFilter(v); setRiskPage(1); }}>
                <SelectTrigger className="h-8 border-border bg-card text-xs text-foreground"><SelectValue placeholder="Flow Kind" /></SelectTrigger>
                <SelectContent className="bg-card border-border">
                  <SelectItem value="all" className="text-foreground">الكل</SelectItem>
                  {flowKindOptions.map((k) => <SelectItem key={k} value={k} className="text-foreground font-mono">{k}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={pnlFilter} onValueChange={(v) => { setPnlFilter(v); setRiskPage(1); }}>
                <SelectTrigger className="h-8 border-border bg-card text-xs text-foreground"><SelectValue placeholder="PnL" /></SelectTrigger>
                <SelectContent className="bg-card border-border">
                  <SelectItem value="all" className="text-foreground">الكل</SelectItem>
                  {(['revenue', 'expense', 'contra_expense', 'none'] as PnlImpact[]).map((p) => (
                    <SelectItem key={p} value={p} className="text-foreground">{PNL_LABELS[p]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={confidenceFilter} onValueChange={(v) => { setConfidenceFilter(v); setRiskPage(1); }}>
                <SelectTrigger className="h-8 border-border bg-card text-xs text-foreground"><SelectValue placeholder="الثقة" /></SelectTrigger>
                <SelectContent className="bg-card border-border">
                  <SelectItem value="all" className="text-foreground">الكل</SelectItem>
                  <SelectItem value="high" className="text-foreground">مرتفع</SelectItem>
                  <SelectItem value="medium" className="text-foreground">متوسط</SelectItem>
                  <SelectItem value="low" className="text-foreground">منخفض</SelectItem>
                </SelectContent>
              </Select>
              <Select value={employeeFilter} onValueChange={(v) => { setEmployeeFilter(v); setRiskPage(1); }}>
                <SelectTrigger className="h-8 border-border bg-card text-xs text-foreground"><SelectValue placeholder="الموظف" /></SelectTrigger>
                <SelectContent className="bg-card border-border">
                  <SelectItem value="all" className="text-foreground">الكل</SelectItem>
                  <SelectItem value="has" className="text-foreground">له موظف</SelectItem>
                  <SelectItem value="missing" className="text-foreground">بدون موظف</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="overflow-x-auto rounded-lg border border-border/50">
              <Table>
                <TableHeader>
                  <TableRow className="border-border hover:bg-transparent">
                    {['التاريخ', 'المبلغ', 'اتجاه', 'نوع', 'فئة', 'ملاحظات', 'Group', 'Kind', 'PnL', 'موظف', 'مصدر', 'ثقة', 'سبب'].map((h) => (
                      <TableHead key={h} className="whitespace-nowrap text-muted-foreground text-[11px]">{h}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {riskPageRows.length === 0 ? (
                    <TableRow><TableCell colSpan={13} className="py-10 text-center text-muted-foreground">لا صفوف خطرة مطابقة</TableCell></TableRow>
                  ) : riskPageRows.map((row) => (
                    <TableRow
                      key={row.cashMoveId}
                      className="cursor-pointer border-border/80 bg-destructive-soft hover:bg-destructive/20"
                      onClick={() => setSelectedRow(row)}
                    >
                      <TableCell className="text-xs">{row.invDate}</TableCell>
                      <TableCell className="font-mono text-xs">{formatMoney(row.amount)}</TableCell>
                      <TableCell className="text-xs">{row.inOut === 'in' ? 'وارد' : 'صادر'}</TableCell>
                      <TableCell className="max-w-[80px] truncate text-xs">{row.invType}</TableCell>
                      <TableCell className="max-w-[90px] truncate text-xs">{row.categoryName || '—'}</TableCell>
                      <TableCell className="max-w-[100px] truncate text-xs text-muted-foreground">{row.notes || '—'}</TableCell>
                      <TableCell><FlowBadge value={row.suggestedFlowGroup} /></TableCell>
                      <TableCell><FlowBadge value={row.suggestedFlowKind} variant="kind" /></TableCell>
                      <TableCell className="text-xs">{PNL_LABELS[row.suggestedPnlImpact]}</TableCell>
                      <TableCell className="font-mono text-xs">{row.suggestedEmpId ? `#${row.suggestedEmpId}` : '—'}</TableCell>
                      <TableCell className="font-mono text-[10px] text-info">{row.matchedRuleSource}</TableCell>
                      <TableCell><ConfidenceBadge c={row.confidence} /></TableCell>
                      <TableCell className="max-w-[140px] truncate text-[10px] text-muted-foreground">{row.reason}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
              <span>{filteredRiskRows.length} صف خطر · صفحة {riskPage}/{riskTotalPages}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={riskPage <= 1} onClick={() => setRiskPage((p) => p - 1)} className="h-7 border-border"><ChevronRight className="h-3 w-3" /></Button>
                <Button size="sm" variant="outline" disabled={riskPage >= riskTotalPages} onClick={() => setRiskPage((p) => p + 1)} className="h-7 border-border"><ChevronLeft className="h-3 w-3" /></Button>
              </div>
            </div>
          </section>

          {/* Employee Payroll */}
          <section className="rounded-xl border border-border/50 bg-card/40 p-4">
            <h2 className="mb-3 text-sm font-medium text-foreground">مراجعة حركات الموظفين</h2>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {employeeGroups.length === 0 ? (
                <p className="text-sm text-muted-foreground">لا حركات مرتبات/سلف في العينة</p>
              ) : employeeGroups.map((g) => (
                <div
                  key={g.empId ?? '__missing__'}
                  className={cn(
                    'rounded-lg border p-3',
                    g.empId == null ? 'border-destructive/30 bg-destructive-soft' : 'border-border/50 bg-background/40',
                  )}
                >
                  <div className="mb-2 flex items-center justify-between">
                    <p className="font-medium text-foreground">{g.empLabel}</p>
                    {g.empId == null && <Badge variant="outline" className="text-[10px] text-destructive">بدون ربط</Badge>}
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>سلف: {g.advances.count} ({formatMoney(g.advances.amount)})</span>
                    <span>مرتب: {g.salaryPayouts.count} ({formatMoney(g.salaryPayouts.amount)})</span>
                    <span>عمولة/بونص: {g.bonusCommission.count} ({formatMoney(g.bonusCommission.amount)})</span>
                    <span>خصومات: {g.deductions.count} ({formatMoney(g.deductions.amount)})</span>
                    {g.missingEmployee.count > 0 && (
                      <span className="col-span-2 text-destructive">بدون موظف: {g.missingEmployee.count}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : null}

      <DetailDrawer row={selectedRow} open={!!selectedRow} onClose={() => setSelectedRow(null)} />
    </div>
  );
}
