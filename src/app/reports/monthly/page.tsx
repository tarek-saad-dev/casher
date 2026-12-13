'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { TrendingUp, TrendingDown, Wallet, Calendar, ChevronDown, Loader2, FileDown, BarChart3 } from 'lucide-react';
import type { MonthlyBusinessReport } from '@/lib/types/monthly-report';
import { useSession } from '@/hooks/useSession';
import { calculateMonthlyFinancialEquations } from '@/lib/reports/monthlyFinancialEquations';
import MonthlyFinancialEquations from '@/components/reports/MonthlyFinancialEquations';
import FinancialClassificationPanel from '@/components/reports/FinancialClassificationPanel';
import { generateMonthlyReportPDF, downloadPDF } from '@/lib/services/MonthlyReportPDFService';

const ARABIC_MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
];

const YEARS = Array.from({ length: 7 }, (_, i) => new Date().getFullYear() - 3 + i);

// Currency formatter
const formatCurrency = (amount: number): string => {
  return new Intl.NumberFormat('ar-EG', {
    style: 'decimal',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount) + ' ج.م';
};

type ScopedMonthlyReport = MonthlyBusinessReport & {
  scope: {
    mode: 'single';
    branch: { BranchID: number; BranchCode: string; BranchName: string; ShortName: string | null };
  };
};

function isCurrentBranchReport(data: unknown, branchId: number): data is ScopedMonthlyReport {
  if (!data || typeof data !== 'object') return false;
  const report = data as Partial<ScopedMonthlyReport>;
  return report.scope?.mode === 'single' && report.scope.branch?.BranchID === branchId &&
    typeof report.scope.branch.BranchName === 'string' &&
    typeof report.scope.branch.BranchCode === 'string' &&
    [report.totalRevenue, report.totalExpenses, report.netProfit, report.totalInvoices].every(
      value => typeof value === 'number' && Number.isFinite(value),
    ) && (report.partners === undefined || (Array.isArray(report.partners) && report.partners.every(
      partner => partner && typeof partner.name === 'string' && typeof partner.percentage === 'number' && Number.isFinite(partner.percentage),
    )));
}

export default function MonthlyBusinessReportPage() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const session = useSession();
  const branch = session.viewBranch ?? session.activeBranch;
  const [attempt, setAttempt] = useState(0);
  const scope = useMemo(() => ({
    year, month, attempt, branchId: branch?.branchId ?? null,
    userId: session.user?.UserID ?? null, tenantId: session.user?.TenantId ?? null,
  }), [year, month, attempt, branch?.branchId, session.user?.UserID, session.user?.TenantId]);
  const hasScope = scope.branchId !== null && scope.userId !== null && !session.loading;
  const [result, setResult] = useState<{ scope: typeof scope; report: ScopedMonthlyReport | null; error: string | null; refreshedAt: Date | null } | null>(null);
  const current = hasScope && result?.scope === scope ? result : null;
  const report = current?.report ?? null;
  const error = current?.error ?? null;
  const loading = session.loading || (hasScope && !current);
  const [pdfLoading, setPdfLoading] = useState(false);
  const pdfLock = useRef(false);

  useEffect(() => {
    document.title = 'تقرير الأرباح الشهرية | نظام Hawai POS';
  }, []);

  useEffect(() => {
    if (!hasScope || scope.branchId === null) return;
    const controller = new AbortController();
    const branchId = scope.branchId;
    const load = async () => {
      try {
        const response = await fetch(`/api/reports/monthly?year=${scope.year}&month=${scope.month}`, {
          signal: controller.signal, cache: 'no-store',
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || 'فشل تحميل التقرير');
        if (!isCurrentBranchReport(data, branchId)) throw new Error('تعذر التحقق من بيانات تقرير الفرع المحدد. أعد تحديث التقرير.');
        if (!controller.signal.aborted) setResult({ scope, report: data, error: null, refreshedAt: new Date() });
      } catch (err) {
        if (!controller.signal.aborted) setResult({ scope, report: null, error: err instanceof Error ? err.message : 'حدث خطأ غير متوقع', refreshedAt: null });
      }
    };
    void load();
    return () => controller.abort();
  }, [scope, hasScope]);

  const handleUpdate = () => setAttempt(value => value + 1);

  const handleExportPDF = async () => {
    if (!report || !current || pdfLock.current) return;
    // Capture the verified report and its period together for this export.
    const snapshot = current;
    pdfLock.current = true;
    setPdfLoading(true);
    try {
      const blob = await generateMonthlyReportPDF({
        month: snapshot.scope.month,
        year: snapshot.scope.year,
        report,
        generatedBy: 'Hawai POS System',
      });

      const fileName = `Monthly-Report-Branch-${report.scope.branch.BranchID}-${snapshot.scope.year}-${String(snapshot.scope.month).padStart(2, '0')}.pdf`;
      downloadPDF(blob, fileName);
    } catch (err) {
      console.error('[MonthlyBusinessReport] PDF Export Error:', err);
      alert('حدث خطأ أثناء تصدير PDF. يرجى المحاولة مرة أخرى.');
    } finally {
      pdfLock.current = false;
      setPdfLoading(false);
    }
  };

  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth() + 1;

  const partners = report?.partners ?? [];
  const partnerEquations = report && partners.length > 0
    ? calculateMonthlyFinancialEquations({
        year,
        month,
        baseAmount: report.classifiedTotals?.cleanNetProfit ?? report.netProfit,
        mode: 'monthly',
        partners,
      })
    : null;

  return (
    <div className="min-h-full bg-background p-3 sm:p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-primary/10 rounded-lg">
              <Wallet className="h-6 w-6 text-primary" />
            </div>
            <div>
              <h1 className="text-2xl font-bold">تقرير الأرباح الشهرية</h1>
              <p className="text-sm text-muted-foreground">
                {ARABIC_MONTHS[month - 1]} {year}
                {isCurrentMonth && ' (الشهر الحالي)'}
              </p>
              {report && <p className="mt-1 break-words text-sm font-medium text-foreground">الفرع: {report.scope.branch.BranchName}</p>}
              {!report && branch && <p className="mt-1 break-words text-xs text-muted-foreground">الفرع المحدد: {branch.branchName}</p>}
            </div>
          </div>

          {/* Export PDF Button - Enabled */}
          <button
            type="button"
            onClick={handleExportPDF}
            aria-busy={pdfLoading || undefined}
            disabled={!report || pdfLoading}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed"
            title="تصدير التقرير PDF للطباعة أو المشاركة"
          >
            {pdfLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>جاري الإنشاء...</span>
              </>
            ) : (
              <>
                <FileDown className="h-4 w-4" />
                <span>تصدير PDF</span>
              </>
            )}
          </button>
        </div>

        {/* Filters */}
        <div className="bg-card border border-border rounded-lg p-4">
          <div className="flex flex-wrap items-end gap-3">
            {/* Month Picker */}
            <div className="min-w-0 flex-1 sm:flex-none">
              <div className="mb-1 flex items-center gap-2"><Calendar className="h-4 w-4 text-muted-foreground" />
              <label htmlFor="monthly-report-month" className="text-sm text-muted-foreground">الشهر</label></div>
              <div className="relative">
                <select
                  id="monthly-report-month"
                  data-drvo-tour="report-period" value={month}
                  onChange={(e) => setMonth(parseInt(e.target.value))}
                  className="min-h-11 w-full appearance-none rounded-lg border border-border bg-surface px-3 pe-9 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-w-[140px]"
                >
                  {ARABIC_MONTHS.map((name, index) => (
                    <option key={index + 1} value={index + 1}>
                      {name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="absolute end-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              </div>
            </div>

            {/* Year Picker */}
            <div className="min-w-0 flex-1 sm:flex-none">
              <label htmlFor="monthly-report-year" className="mb-1 block text-sm text-muted-foreground">السنة</label>
              <div className="relative">
                <select
                  id="monthly-report-year"
                  value={year}
                  onChange={(e) => setYear(parseInt(e.target.value))}
                  className="min-h-11 w-full appearance-none rounded-lg border border-border bg-surface px-3 pe-9 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-w-[100px]"
                >
                  {YEARS.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
                <ChevronDown className="absolute end-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              </div>
            </div>

            {/* Update Button */}
            <button
              type="button"
              data-drvo-tour="report-refresh" onClick={handleUpdate}
              disabled={loading || !hasScope}
              aria-busy={loading || undefined}
              className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-primary-foreground hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed sm:w-auto"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>جاري التحميل...</span>
                </>
              ) : (
                <>
                  <BarChart3 className="h-4 w-4" />
                  <span>تحديث التقرير</span>
                </>
              )}
            </button>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">التقرير يخص الفرع المحدد فقط، ويتم تحميله عند تغيير الشهر أو السنة. {current?.refreshedAt && <>آخر تحديث: {current.refreshedAt.toLocaleTimeString('ar-EG', { timeZone: 'Africa/Cairo' })}</>}</p>
        </div>

        {loading && <p role="status" aria-busy="true" className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">جاري تحميل تقرير الفترة والفرع المحددين...</p>}

        {/* Error State */}
        {error && (
          <div role="alert" className="space-y-3 rounded-lg border border-destructive/30 bg-destructive-soft p-4">
            <p className="text-destructive font-medium">خطأ: {error}</p>
            <button type="button" onClick={handleUpdate} className="min-h-11 rounded-lg border border-border bg-card px-4 text-sm font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring">إعادة المحاولة</button>
          </div>
        )}

        {/* Report Content - Simplified Version */}
        {report && (
          <div className="space-y-6">
            <FinancialClassificationPanel
              payload={report}
              loading={loading}
              variant="profit"
              legacyNetProfit={report.netProfit}
            />

            {/* 3 Simple Cards: Revenue, Expenses, Net Profit */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Revenue Card */}
              <div className="bg-card border border-border rounded-lg p-6">
                <div className="flex items-center justify-between mb-4">
                  <div className="p-2 bg-success-soft rounded-lg">
                    <TrendingUp className="h-6 w-6 text-success" />
                  </div>
                  <span className="text-sm text-muted-foreground">إجمالي الوارد</span>
                </div>
                <div className="text-2xl font-bold text-success">
                  {formatCurrency(report.totalRevenue)}
                </div>
                <div className="text-xs text-muted-foreground mt-1">Revenue</div>
              </div>

              {/* Expenses Card */}
              <div className="bg-card border border-border rounded-lg p-6">
                <div className="flex items-center justify-between mb-4">
                  <div className="p-2 bg-destructive-soft rounded-lg">
                    <TrendingDown className="h-6 w-6 text-destructive" />
                  </div>
                  <span className="text-sm text-muted-foreground">إجمالي المصروف</span>
                </div>
                <div className="text-2xl font-bold text-destructive">
                  {formatCurrency(report.totalExpenses)}
                </div>
                <div className="text-xs text-muted-foreground mt-1">Expenses</div>
              </div>

              {/* Net Profit Card */}
              <div className="bg-card border border-border rounded-lg p-6">
                <div className="flex items-center justify-between mb-4">
                  <div className="p-2 bg-info-soft rounded-lg">
                    <Wallet className="h-6 w-6 text-info" />
                  </div>
                  <span className="text-sm text-muted-foreground">صافي الربح</span>
                </div>
                <div className={`text-2xl font-bold ${report.netProfit >= 0 ? 'text-info' : 'text-warning'}`}>
                  {formatCurrency(report.netProfit)}
                </div>
                <div className="text-xs text-muted-foreground mt-1">Net Profit</div>
              </div>
            </div>

            {partnerEquations && (
              <MonthlyFinancialEquations
                result={partnerEquations}
                title="توزيع أرباح الشركاء"
                baseAmountLabel="صافي الربح"
                distributableLabel="المبلغ النهائي القابل للتوزيع"
                lossDistributableLabel="خسارة قابلة للتوزيع"
                variant="monthly"
              />
            )}

            {/* Data Source Info */}
            <div className="bg-muted/30 border border-border/50 rounded-lg p-4">
              <p className="text-xs text-muted-foreground text-center">
                مصدر الوارد: تقرير خدمات الموظفين | صافي الربح: الخزنة | المصروفات: محسوبة (الوارد - الصافي)
              </p>
            </div>
          </div>
        )}

        {/* Empty State - No Report Yet */}
        {!report && !loading && !error && (
          <div className="bg-card border border-border rounded-lg p-12 text-center">
            <Wallet className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
            <p className="text-lg text-muted-foreground">
              {hasScope ? 'لم يتم تحميل تقرير لهذه الفترة بعد.' : 'تعذر تحديد فرع التقرير. تحقق من جلسة الدخول والفرع المحدد.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
