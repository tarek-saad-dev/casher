'use client';

import { useState, useEffect, useCallback, useMemo, useRef, Suspense } from 'react';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import { AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import PartnersReportFilters from '@/components/reports/partners/PartnersReportFilters';
import PartnersEmployeesSection from '@/components/reports/partners/PartnersEmployeesSection';
import PartnersEmployeeFlowSection from '@/components/reports/partners/PartnersEmployeeFlowSection';
import ExpensesByCategorySection from '@/components/reports/partners/ExpensesByCategorySection';
import PartnersOperatingNetFlowSection from '@/components/reports/partners/PartnersOperatingNetFlowSection';
import PartnersFinalSettlementSection from '@/components/reports/partners/PartnersFinalSettlementSection';
import FinancialClassificationPanel from '@/components/reports/FinancialClassificationPanel';
import { usePermissions } from '@/components/providers/PermissionsProvider';
import { ARABIC_MONTHS } from '@/components/reports/partners/partnersReportUtils';
import { isStaffLayoutUser } from '@/lib/partnerAccess';
import {
  clampPartnersReportMonth,
  getPartnersReportCurrentMonth,
  isAtPartnersReportMinimum,
  getPartnersReportMaximum,
  isAfterPartnersReportMaximum,
  restrictPartnersReportPeriod,
} from '@/lib/reports/partnersReportPeriod';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import {
  downloadPDF,
  generatePartnersReportPDF,
} from '@/lib/services/partnersReportPdfService';

function parseYearFromParams(value: string | null, fallback: number): number {
  const parsed = value ? parseInt(value, 10) : fallback;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseMonthFromParams(value: string | null, fallback: number): number {
  const parsed = value ? parseInt(value, 10) : fallback;
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 12) return fallback;
  return parsed;
}

function resolvePartnersReportPeriod(
  yearParam: string | null,
  monthParam: string | null,
  now: Date,
  maximum?: { year: number; month: number }
): { year: number; month: number } {
  const fallback = getPartnersReportCurrentMonth(now);
  const rawYear = parseYearFromParams(yearParam, fallback.year);
  const rawMonth = parseMonthFromParams(monthParam, fallback.month);
  return clampPartnersReportMonth(rawYear, rawMonth, maximum);
}

export type PartnersReportPageViewProps = {
  title: string;
  subtitle?: string;
  /** Absolute API path without query, e.g. `/api/admin/reports/partners` */
  apiPath: string;
  documentTitle?: string;
  /** Show unadjusted ledger salary/target details only on the real report. */
  showSalaryBreakdown?: boolean;
};

function PartnersReportPageContent({
  title,
  subtitle = 'ملخص الأداء المالي الشهري',
  apiPath,
  documentTitle,
  showSalaryBreakdown = false,
}: PartnersReportPageViewProps) {
  const now = new Date();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { access } = usePermissions();
  const restricted = access ? restrictPartnersReportPeriod(access) : false;
  const latest = getPartnersReportMaximum(now);
  const maximumYear = restricted ? latest.year : undefined;
  const maximumMonth = restricted ? latest.month : undefined;
  const maximum = useMemo(() => maximumYear !== undefined && maximumMonth !== undefined ? { year: maximumYear, month: maximumMonth } : undefined, [maximumYear, maximumMonth]);

  const initialPeriod = resolvePartnersReportPeriod(
    searchParams.get('year'),
    searchParams.get('month'),
    now, maximum
  );

  const [year, setYear] = useState(initialPeriod.year);
  const [month, setMonth] = useState(initialPeriod.month);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<PartnersMonthlyReportResponse | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [printLoading, setPrintLoading] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);

  /** Print is for manager/admin staff only — never partner-only or other roles. */
  const showPrint = useMemo(() => {
    if (!access || access.isPartnerOnly) return false;
    return access.isSuperAdmin || isStaffLayoutUser(access.roles);
  }, [access]);

  const fetchIdRef = useRef(0);
  const hasSyncedInitialUrlRef = useRef(false);

  const syncUrl = useCallback((newYear: number, newMonth: number) => {
    router.replace(`${pathname}?year=${newYear}&month=${newMonth}`, { scroll: false });
  }, [pathname, router]);

  const fetchReport = useCallback(async (targetYear: number, targetMonth: number) => {
    const period = clampPartnersReportMonth(targetYear, targetMonth, restricted ? getPartnersReportMaximum() : undefined);
    const fetchId = ++fetchIdRef.current;
    setLoading(true);
    setError(null);

    try {
      const response = await fetch(
        `${apiPath}?year=${period.year}&month=${period.month}`
      );

      if (fetchId !== fetchIdRef.current) return;

      if (response.status === 401) {
        throw new Error('غير مصرح — يرجى تسجيل الدخول');
      }
      if (response.status === 403) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.code === 'PARTNER_REPORT_UNPUBLISHED' ? body.error : 'غير مصرح — لا تملك صلاحية عرض هذا التقرير');
      }
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'فشل تحميل التقرير');
      }

      const data: PartnersMonthlyReportResponse = await response.json();
      if (fetchId !== fetchIdRef.current) return;

      setReport(data);
      setLastRefresh(new Date());
    } catch (err) {
      if (fetchId !== fetchIdRef.current) return;
      const message = err instanceof Error ? err.message : 'حدث خطأ غير متوقع';
      setError(message);
      setReport(null);
    } finally {
      if (fetchId === fetchIdRef.current) {
        setLoading(false);
      }
    }
  }, [apiPath, restricted]);

  const applyPeriod = useCallback((newYear: number, newMonth: number) => {
    const period = clampPartnersReportMonth(newYear, newMonth, restricted ? getPartnersReportMaximum() : undefined);
    setReport(null);
    setYear(period.year);
    setMonth(period.month);
    syncUrl(period.year, period.month);
    fetchReport(period.year, period.month);
  }, [fetchReport, syncUrl, restricted]);

  useEffect(() => {
    document.title = `${documentTitle ?? title} | نظام نقاط البيع`;
  }, [documentTitle, title]);

  useEffect(() => {
    const resolved = resolvePartnersReportPeriod(
      searchParams.get('year'),
      searchParams.get('month'),
      new Date(), maximum
    );

    const urlYear = parseYearFromParams(searchParams.get('year'), resolved.year);
    const urlMonth = parseMonthFromParams(searchParams.get('month'), resolved.month);
    const urlNeedsCorrection = urlYear !== resolved.year || urlMonth !== resolved.month;

    if (urlNeedsCorrection) {
      ++fetchIdRef.current;
      setReport(null);
      setYear(resolved.year);
      setMonth(resolved.month);
      setLoading(true);
      syncUrl(resolved.year, resolved.month);
      return;
    }

    if (!hasSyncedInitialUrlRef.current) {
      hasSyncedInitialUrlRef.current = true;
      if (
        searchParams.get('year') == null ||
        searchParams.get('month') == null ||
        urlNeedsCorrection
      ) {
        syncUrl(resolved.year, resolved.month);
      }
    }

    if (resolved.year !== year || resolved.month !== month) {
      setYear(resolved.year);
      setMonth(resolved.month);
    }

    setReport(null);
    fetchReport(resolved.year, resolved.month);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, maximum, restricted]);

  const currentPeriod = getPartnersReportCurrentMonth(now);
  const isCurrentMonth = year === currentPeriod.year && month === currentPeriod.month;
  const hasManualEmployeeNumbers = Boolean(
    report?.employeeSummary.some((row) => row.hasSpecialAccounting)
  );

  const goToPreviousMonth = () => {
    if (isAtPartnersReportMinimum(year, month)) return;

    if (month === 1) {
      applyPeriod(year - 1, 12);
      return;
    }
    applyPeriod(year, month - 1);
  };

  const goToNextMonth = () => {
    if (maximum && !isAfterPartnersReportMaximum(maximum.year, maximum.month, { year, month })) return;
    if (month === 12) applyPeriod(year + 1, 1);
    else applyPeriod(year, month + 1);
  };

  const goToCurrentMonth = () => {
    applyPeriod(currentPeriod.year, currentPeriod.month);
  };

  const handlePrint = async () => {
    if (!showPrint || !report || printLoading) return;

    setPrintLoading(true);
    try {
      const blob = await generatePartnersReportPDF({
        report,
        title,
        subtitle,
        year,
        month,
      });
      const fileName = `Partners-Report-${year}-${String(month).padStart(2, '0')}.pdf`;
      downloadPDF(blob, fileName);
    } catch (err) {
      console.error('[PartnersReport] PDF export error:', err);
      const message = err instanceof Error ? err.message : 'حدث خطأ أثناء تجهيز ملف الطباعة';
      setPrintError(message);
    } finally {
      setPrintLoading(false);
    }
  };

  return (
    <>
      <style jsx global>{`
        @media print {
          body {
            background: white !important;
            color: black !important;
          }
          .partners-report-surface {
            --background: #ffffff;
            --card: #ffffff;
            --foreground: #111827;
            --muted: #f3f4f6;
            --muted-foreground: #4b5563;
            --surface-muted: #f3f4f6;
            --border: #d1d5db;
            --brand: #0f766e;
            --brand-soft: #f0fdfa;
            --success: #166534;
            --success-soft: #f0fdf4;
            --destructive: #b91c1c;
            --destructive-soft: #fef2f2;
            --warning: #92400e;
            --warning-soft: #fffbeb;
            --info: #1d4ed8;
            --info-soft: #eff6ff;
          }
          nav, header, aside, footer {
            display: none !important;
          }
          .print\\:hidden {
            display: none !important;
          }
          table {
            page-break-inside: auto;
          }
          tr {
            page-break-inside: avoid;
            page-break-after: auto;
          }
          .financial-flow .operator {
            display: none !important;
          }
          .financial-flow {
            display: block !important;
          }
          .financial-flow > div {
            margin-bottom: 0.75rem;
          }
        }
      `}</style>

      <div
        className="partners-report-surface px-3 py-3 sm:px-5 sm:py-4 lg:px-6 lg:py-6 space-y-3 sm:space-y-4 max-w-[1600px] mx-auto w-full min-w-0 overflow-x-hidden print:p-4 print:max-w-none"
        dir="rtl"
      >
        <div className="hidden print:block mb-4">
          <h1 className="text-xl sm:text-2xl font-bold text-foreground">{title}</h1>
          <p className="text-sm text-muted-foreground">
            {subtitle} — {ARABIC_MONTHS[month - 1]} {year}
          </p>
        </div>

        <header className="print:hidden text-right w-full min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-foreground tracking-tight">
            {title}
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-muted-foreground">
            {subtitle}
          </p>
        </header>

        <PartnersReportFilters
          year={year}
          month={month}
          loading={loading}
          lastRefresh={lastRefresh}
          isCurrentMonth={isCurrentMonth}
          maximum={maximum}
          onYearChange={(y) => applyPeriod(y, month)}
          onMonthChange={(m) => applyPeriod(year, m)}
          onPreviousMonth={goToPreviousMonth}
          onNextMonth={goToNextMonth}
          onCurrentMonth={goToCurrentMonth}
          onRefresh={() => fetchReport(year, month)}
          onPrint={() => {
            void handlePrint();
          }}
          printLoading={printLoading}
          showPrint={showPrint}
        />

        {error && !report && (
          <div className="print:hidden flex flex-col items-center gap-4 rounded-xl border border-destructive/20 bg-destructive-soft p-4 sm:p-6 w-full min-w-0">
            <div className="flex items-start gap-2 text-destructive text-sm text-center max-w-full">
              <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden />
              <span className="break-words">{error}</span>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => fetchReport(year, month)}
              className="min-h-11 w-full sm:w-auto border-border"
            >
              إعادة المحاولة
            </Button>
          </div>
        )}

        {(!maximum || !isAfterPartnersReportMaximum(year, month, maximum)) && (report || loading) && (
          <>
            <FinancialClassificationPanel
              payload={report ?? undefined}
              loading={loading}
              variant="profit"
              legacyNetProfit={report?.classifiedPartnerSplit?.legacyOperatingNet}
              partnerSplitExplanation={report?.classifiedPartnerSplit?.explanation}
            />

            <PartnersEmployeesSection
              showSalaryBreakdown={showSalaryBreakdown}
              rows={report?.employeeSummary ?? []}
              totals={
                report?.employeeSummaryTotals ?? {
                  totalShopRevenue: 0,
                  totalPaidSalaryAndAdvances: 0,
                }
              }
              loading={loading}
            />

            <PartnersEmployeeFlowSection
              year={year}
              month={month}
              totals={
                report?.employeeSummaryTotals ?? {
                  totalShopRevenue: 0,
                  totalPaidSalaryAndAdvances: 0,
                }
              }
              storeOtherBusinessIncome={report?.summary.storeOtherBusinessIncome ?? 0}
              loading={loading}
            />

            <ExpensesByCategorySection
              year={year}
              month={month}
              rows={report?.expensesByCategory ?? []}
              totalOperatingExpenses={report?.summary.operatingExpenses ?? 0}
              loading={loading}
              error={error}
              onRetry={() => fetchReport(year, month)}
            />

            <PartnersOperatingNetFlowSection
              totals={
                report?.employeeSummaryTotals ?? {
                  totalShopRevenue: 0,
                  totalPaidSalaryAndAdvances: 0,
                }
              }
              filteredOperatingExpenses={report?.summary.operatingExpenses ?? 0}
              storeOtherBusinessIncome={report?.summary.storeOtherBusinessIncome ?? 0}
              loading={loading}
            />

            <PartnersFinalSettlementSection
              year={year}
              month={month}
              totals={
                report?.employeeSummaryTotals ?? {
                  totalShopRevenue: 0,
                  totalPaidSalaryAndAdvances: 0,
                }
              }
              partners={report?.partners ?? []}
              filteredOperatingExpenses={report?.summary.operatingExpenses ?? 0}
              storeOtherBusinessIncome={report?.summary.storeOtherBusinessIncome ?? 0}
              loading={loading}
              classifiedOperatingNet={
                hasManualEmployeeNumbers
                  ? undefined
                  : report?.classifiedPartnerSplit?.cleanNetProfit
              }
              legacyOperatingNet={report?.classifiedPartnerSplit?.legacyOperatingNet}
              managementFeePercent={report?.managementFeePercent}
            />
          </>
        )}
      </div>
      {/* Alert replacement: both buttons dismiss. ConfirmDialog needs a
          hideCancel/alert mode to show a single acknowledgement button. */}
      <ConfirmDialog
        open={!!printError}
        title={printError ?? ''}
        confirmLabel="حسنًا"
        cancelLabel="إغلاق"
        onConfirm={() => setPrintError(null)}
        onCancel={() => setPrintError(null)}
      />
    </>
  );
}

export default function PartnersReportPageView(props: PartnersReportPageViewProps) {
  return (
    <Suspense fallback={
      <div className="px-3 py-6 text-sm sm:text-base text-muted-foreground text-center w-full min-w-0" dir="rtl">
        جاري تحميل التقرير...
      </div>
    }>
      <PartnersReportPageContent {...props} />
    </Suspense>
  );
}
