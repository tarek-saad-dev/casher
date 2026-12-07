'use client';

/**
 * TreasuryDailyView — shared view for /treasury/daily (admin) and /cashier/treasury/daily (cashier).
 *
 * Cashier view is read-only.
 * Scope can be tightened to current user/shift if needed by passing userId filter.
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { Loader2, Lock, Calculator, ArrowRightLeft, TrendingUp, TrendingDown } from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import TreasuryFiltersBar, { type TreasuryFilterSelection } from '@/components/treasury/TreasuryFiltersBar';
import TreasuryKpiCards from '@/components/treasury/TreasuryKpiCards';
import TreasuryHoldBreakdown from '@/components/treasury/TreasuryHoldBreakdown';
import PaymentMethodBreakdownTable from '@/components/treasury/PaymentMethodBreakdownTable';
import TreasuryMovementsTable from '@/components/treasury/TreasuryMovementsTable';
import TreasuryClosePanel from '@/components/treasury/TreasuryClosePanel';
import ShiftCloseReconPanel from '@/components/treasury/ShiftCloseReconPanel';
import FinancialClassificationPanel from '@/components/reports/FinancialClassificationPanel';
import { useSession } from '@/hooks/useSession';
import PaymentMethodDetailsModal from '@/components/treasury/PaymentMethodDetailsModal';
import PaymentTransferModal from '@/components/treasury/PaymentTransferModal';
import PastDateTransferModal from '@/components/treasury/PastDateTransferModal';
import PastDateIncomeModal from '@/components/treasury/PastDateIncomeModal';
import PastDateExpenseModal from '@/components/treasury/PastDateExpenseModal';
import type {
  DailyTreasuryData,
  TreasuryMovementsResponse,
  CurrentDayShift,
} from '@/lib/types/treasury';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface TreasuryDailyViewProps {
  canCloseDay?: boolean;
  /** Cashier shift treasury close (does not close the business day). */
  canCloseShift?: boolean;
  /** When closing shift, prefer this shiftMoveId (usually the cashier's open shift). */
  defaultShiftMoveId?: number | null;
  canTransfer?: boolean;
  canAddPastRevenue?: boolean;
  canAddPastExpense?: boolean;
  canDeleteMove?: boolean;
  pageTitle?: string;
  pageSubtitle?: string;
  onShiftClosed?: () => void;
}

function equalFilters(a: TreasuryFilterSelection, b: TreasuryFilterSelection) {
  return a.newDay === b.newDay && a.dateFrom === b.dateFrom && a.dateTo === b.dateTo && a.shiftMoveId === b.shiftMoveId && a.userId === b.userId;
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function TreasuryDailyView(props: TreasuryDailyViewProps) {
  const { user } = useSession();
  return <TreasuryDailyViewContent key={user?.ActiveBranchID ?? 'no-branch'} {...props} />;
}

function TreasuryDailyViewContent({
  canCloseDay       = true,
  canCloseShift     = false,
  defaultShiftMoveId = null,
  canTransfer       = true,
  canAddPastRevenue = true,
  canAddPastExpense = true,
  canDeleteMove     = true,
  pageTitle         = 'قفل اليوم / الخزنة اليومية',
  pageSubtitle      = 'متابعة الحركات المالية وقفل اليوم',
  onShiftClosed,
}: TreasuryDailyViewProps) {
  const searchParams = useSearchParams();
  const managerClosingDate =
    searchParams.get('managerClosing') === '1' &&
    /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('date') || '')
      ? searchParams.get('date')
      : null;
  const { shift, refresh, user } = useSession();
  const [currentDayShift, setCurrentDayShift] = useState<CurrentDayShift | null>(null);

  const [showClosePanel,      setShowClosePanel]      = useState(false);
  const [showShiftClosePanel, setShowShiftClosePanel] = useState(false);
  const [showTransferModal,   setShowTransferModal]   = useState(false);
  const [showPastIncomeModal, setShowPastIncomeModal] = useState(false);
  const [showPastExpenseModal,setShowPastExpenseModal]= useState(false);
  const [movementsPage,       setMovementsPage]       = useState(1);
  const [holdReloadSignal,    setHoldReloadSignal]    = useState(0);

  const [detailsModal, setDetailsModal] = useState<{
    paymentMethodKey: string;
    paymentMethodName: string;
  } | null>(null);

  const [filters, setFilters] = useState<TreasuryFilterSelection>({ newDay: managerClosingDate, dateFrom: null, dateTo: null, shiftMoveId: null, userId: null });
  const filterTouched = useRef(false);
  const [currentAttempt, setCurrentAttempt] = useState(0);
  const [currentError, setCurrentError] = useState<string | null>(null);
  const invalidRange = !!(filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo);

  const scope = useMemo(() => ({ filters, branchId: user?.ActiveBranchID, reload: holdReloadSignal }), [filters, user?.ActiveBranchID, holdReloadSignal]);
  const movementScope = useMemo(() => ({ scope, page: movementsPage }), [scope, movementsPage]);
  const [summaryResult, setSummaryResult] = useState<{ scope: typeof scope; data: DailyTreasuryData | null; error: string | null } | null>(null);
  const [movementResult, setMovementResult] = useState<{ scope: typeof movementScope; data: TreasuryMovementsResponse | null; error: string | null } | null>(null);
  const hasSelection = !invalidRange && (filters.newDay !== null || filters.dateFrom !== null || filters.dateTo !== null);
  const currentSummary = summaryResult?.scope === scope ? summaryResult : null;
  const currentMovements = movementResult?.scope === movementScope ? movementResult : null;
  const treasuryData = hasSelection ? currentSummary?.data ?? null : null;
  const movementsData = hasSelection ? currentMovements?.data ?? null : null;
  const loading = hasSelection && !currentSummary;
  const movementsLoading = hasSelection && !currentMovements;
  const error = hasSelection ? currentSummary?.error ?? null : null;
  const movementsError = hasSelection ? currentMovements?.error ?? null : null;
  const [movementRetry, setMovementRetry] = useState(0);

  // ── Data loading ────────────────────────────────────────────────────────────

  useEffect(() => {
    const controller = new AbortController();
    setCurrentError(null);
    const load = async () => {
      try {
        const res = await fetch('/api/treasury/current', { signal: controller.signal, cache: 'no-store' });
        if (!res.ok) throw new Error('تعذر تحميل يوم العمل الحالي');
        const data: CurrentDayShift = await res.json();
        if (controller.signal.aborted) return;
        setCurrentDayShift(data);
        if (filterTouched.current) return;
        const selectedDay = managerClosingDate ?? data.currentDay?.newDay ?? null;
        const preferredShiftId = defaultShiftMoveId ?? shift?.ID ?? data.currentShift?.shiftMoveId ?? null;
        const next: TreasuryFilterSelection = {
          newDay: selectedDay, dateFrom: null, dateTo: null, userId: null,
          shiftMoveId: canCloseShift && selectedDay !== null && selectedDay === data.currentDay?.newDay ? preferredShiftId : null,
        };
        setFilters(prev => equalFilters(prev, next) ? prev : next);
      } catch (err) {
        if (!controller.signal.aborted) setCurrentError(err instanceof Error ? err.message : 'تعذر تحميل يوم العمل الحالي');
      }
    };
    void load();
    return () => controller.abort();
    // Bootstrap only; manual filter selections are never overwritten by session refresh.
  }, [currentAttempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (scope.filters.newDay !== null) params.append('newDay', scope.filters.newDay.toString());
    if (scope.filters.dateFrom) params.append('dateFrom', scope.filters.dateFrom);
    if (scope.filters.dateTo) params.append('dateTo', scope.filters.dateTo);
    if (scope.filters.shiftMoveId !== null) params.append('shiftMoveId', scope.filters.shiftMoveId.toString());
    if (scope.filters.userId !== null) params.append('userId', scope.filters.userId.toString());
    return params.toString();
  }, [scope]);

  useEffect(() => {
    if (!hasSelection) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await fetch(`/api/treasury/daily-summary?${query}`, { signal: controller.signal, cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'فشل تحميل بيانات الخزنة');
        if (!controller.signal.aborted) setSummaryResult({ scope, data, error: null });
      } catch (err) {
        if (!controller.signal.aborted) setSummaryResult({ scope, data: null, error: err instanceof Error ? err.message : 'حدث خطأ غير متوقع' });
      }
    };
    void load();
    return () => controller.abort();
  }, [scope, query, hasSelection]);

  useEffect(() => {
    if (!hasSelection) return;
    const controller = new AbortController();
    const params = new URLSearchParams(query);
    params.append('page', movementScope.page.toString());
    params.append('pageSize', '50');
    const load = async () => {
      try {
        const res = await fetch(`/api/treasury/movements?${params}`, { signal: controller.signal, cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'فشل تحميل الحركات');
        if (!controller.signal.aborted) setMovementResult({ scope: movementScope, data, error: null });
      } catch (err) {
        if (!controller.signal.aborted) setMovementResult({ scope: movementScope, data: null, error: err instanceof Error ? err.message : 'فشل تحميل الحركات' });
      }
    };
    void load();
    return () => controller.abort();
  }, [movementScope, query, hasSelection, movementRetry]);

  // ── Handlers ────────────────────────────────────────────────────────────────

  const handleFilterChange = (newFilters: typeof filters) => {
    filterTouched.current = true;
    if (equalFilters(filters, newFilters)) return;
    setFilters(newFilters);
    setMovementsPage(1);
    setDetailsModal(null);
    setShowClosePanel(false);
  };

  const handleReload = () => {
    setHoldReloadSignal((s) => s + 1);
  };

  const hasAdminActions =
    (canCloseDay || canTransfer || canAddPastRevenue || canAddPastExpense) &&
    treasuryData &&
    treasuryData.paymentMethods.length > 0;

  const activeShiftMoveId = canCloseShift
    ? (shift?.ID ?? defaultShiftMoveId ?? null)
    : (filters.shiftMoveId ??
      defaultShiftMoveId ??
      shift?.ID ??
      currentDayShift?.currentShift?.shiftMoveId ??
      null);

  const canShowShiftClose = canCloseShift && activeShiftMoveId != null;

  const handleShiftClosed = async () => {
    await refresh();
    handleReload();
    onShiftClosed?.();
  };

  const fmt = (n: number) =>
    new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="min-h-full bg-background p-3 sm:p-6">
      <div className="max-w-7xl mx-auto space-y-6">

        {/* ── Header ── */}
        <PageHeader title={pageTitle} description={pageSubtitle} icon={<Calculator />} eyebrow="الإدارة المالية">

          {(hasAdminActions || canShowShiftClose) && (
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              {canAddPastRevenue && (
                <button
                  onClick={() => setShowPastIncomeModal(true)}
                  className="flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 bg-success-soft text-success border border-success/30 rounded-xl text-xs sm:text-sm font-medium hover:bg-success/15 transition-colors"
                >
                  <TrendingUp className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                  <span className="hidden sm:inline">اضافه ايراد في يوم سابق</span>
                  <span className="sm:hidden">اضافه ايراد</span>
                </button>
              )}
              {canAddPastExpense && (
                <button
                  data-drvo-tour="treasury-expense" onClick={() => setShowPastExpenseModal(true)}
                  className="flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 bg-destructive-soft text-destructive border border-destructive/30 rounded-xl text-xs sm:text-sm font-medium hover:bg-destructive/15 transition-colors"
                >
                  <TrendingDown className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                  <span className="hidden sm:inline">اضافه مصروف في يوم سابق</span>
                  <span className="sm:hidden">اضافه مصروف</span>
                </button>
              )}
              {canTransfer && (
                <button
                  onClick={() => setShowTransferModal(true)}
                  className="flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 bg-info-soft text-info border border-info/30 rounded-xl text-xs sm:text-sm font-medium hover:bg-info/15 transition-colors"
                >
                  <ArrowRightLeft className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                  <span className="hidden sm:inline">تحويل في يوم سابق</span>
                  <span className="sm:hidden">تحويل</span>
                </button>
              )}
              {canCloseDay && (
                <button
                  onClick={() => setShowClosePanel(true)}
                  className="flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 bg-warning-soft text-warning border border-warning/30 rounded-xl text-xs sm:text-sm font-medium hover:bg-warning/15 transition-colors"
                >
                  <Lock className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                  <span className="hidden sm:inline">قفل اليوم</span>
                  <span className="sm:hidden">قفل</span>
                </button>
              )}
              {canShowShiftClose && (
                <button
                  onClick={() => setShowShiftClosePanel(true)}
                  className="flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 bg-warning-soft text-warning border border-warning/30 rounded-xl text-xs sm:text-sm font-medium hover:bg-warning/15 transition-colors"
                >
                  <Lock className="h-3.5 sm:h-4 w-3.5 sm:w-4" />
                  <span className="hidden sm:inline">تقفيل الوردية</span>
                  <span className="sm:hidden">تقفيل</span>
                </button>
              )}
            </div>
          )}
        </PageHeader>

        {/* ── Filters ── */}
        <TreasuryFiltersBar
          value={filters}
          onFilterChange={handleFilterChange}
          currentDay={currentDayShift?.currentDay || null}
          currentShift={currentDayShift?.currentShift || null}
        />

        {currentError && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/25 bg-warning-soft p-3 text-sm text-foreground"><span>{currentError}</span><button type="button" onClick={() => setCurrentAttempt(v => v + 1)} className="min-h-11 rounded-lg border border-border bg-card px-3">إعادة تحميل اليوم الحالي</button></div>}
        {invalidRange && <p role="alert" className="rounded-xl border border-destructive/20 bg-destructive-soft p-3 text-sm text-destructive">تاريخ البداية يجب أن يسبق تاريخ النهاية أو يساويه.</p>}

        {/* ── Error ── */}
        {error && (
          <div role="alert" className="space-y-3 rounded-xl border border-destructive/20 bg-destructive-soft p-4">
            <p className="text-destructive">{error}</p>
            <button type="button" onClick={handleReload} className="min-h-11 rounded-lg border border-border bg-card px-4 text-sm font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring">إعادة تحميل الخزنة</button>
          </div>
        )}

        {/* ── Loading ── */}
        {loading && !treasuryData && (
          <div role="status" aria-busy="true" className="bg-card border border-border rounded-2xl p-12">
            <div className="flex flex-col items-center justify-center gap-4">
              <Loader2 className="h-12 w-12 animate-spin text-warning" />
              <p className="text-muted-foreground">جاري تحميل بيانات الخزنة...</p>
            </div>
          </div>
        )}

        {/* ── Content ── */}
        {!loading && treasuryData && (
          <>
            {/* Total Money Banner */}
            {(() => {
              const totalNet = treasuryData.paymentMethods.reduce((s, p) => s + p.net, 0);
              return (
                <div className={`rounded-xl sm:rounded-2xl border p-3 sm:p-5 shadow-lg ${totalNet >= 0
                  ? 'bg-success-soft border-success/20'
                  : 'bg-destructive-soft border-destructive/20'}`}>
                  <div className="flex flex-col gap-3 sm:gap-4">
                    <div className="flex items-center gap-2 sm:gap-3">
                      <div className={`p-2 sm:p-3 rounded-xl ${totalNet >= 0 ? 'bg-success-soft' : 'bg-destructive-soft'}`}>
                        <Calculator className={`h-5 sm:h-6 w-5 sm:w-6 ${totalNet >= 0 ? 'text-success' : 'text-destructive'}`} />
                      </div>
                      <div>
                        <p className={`text-xs font-semibold tracking-wide ${totalNet >= 0 ? 'text-success' : 'text-destructive'}`}>
                          صافي حركة الخزنة للفترة
                        </p>
                        <p className="text-[10px] sm:text-xs text-muted-foreground mt-0.5">جمع صافي كل طرق الدفع للفترة المحددة</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-center sm:justify-end gap-3 sm:gap-5">
                      {treasuryData.paymentMethods.map((pm) => (
                        <div key={pm.paymentMethodKey} className="min-w-0 max-w-full text-center">
                          <p className="text-[10px] sm:text-[11px] text-muted-foreground mb-0.5 break-words">{pm.paymentMethodName}</p>
                          <p className={`text-xs sm:text-sm font-bold ${pm.net >= 0 ? 'text-success' : 'text-destructive'}`}>
                            {fmt(pm.net)}<span className="text-[9px] sm:text-[10px] font-normal mr-0.5">ج.م</span>
                          </p>
                        </div>
                      ))}
                      <div className={`h-6 sm:h-8 w-px hidden sm:block ${totalNet >= 0 ? 'bg-success-soft' : 'bg-destructive-soft'}`} />
                      <div className="text-center w-full sm:w-auto mt-2 sm:mt-0 border-t sm:border-t-0 pt-2 sm:pt-0 border-border">
                        <p className={`text-[10px] sm:text-[11px] font-medium mb-0.5 ${totalNet >= 0 ? 'text-success' : 'text-destructive'}`}>الإجمالي</p>
                        <p className={`text-xl sm:text-2xl font-bold ${totalNet >= 0 ? 'text-success' : 'text-destructive'}`}>
                          {fmt(totalNet)}<span className="text-xs sm:text-sm font-normal mr-1">ج.م</span>
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            <TreasuryHoldBreakdown filters={filters} reloadSignal={holdReloadSignal} />

            <TreasuryKpiCards summary={treasuryData.summary} loading={loading} />

            <FinancialClassificationPanel
              payload={treasuryData}
              loading={loading}
              variant="treasury"
              showCleanNetProfit={false}
            />

            <PaymentMethodBreakdownTable
              paymentMethods={treasuryData.paymentMethods}
              loading={loading}
              onViewDetails={(key, name) => setDetailsModal({ paymentMethodKey: key, paymentMethodName: name })}
            />

            {movementsError && <div role="alert" className="space-y-2 rounded-xl border border-destructive/20 bg-destructive-soft p-4">
              <p className="text-sm text-destructive">{movementsError}</p>
              <button type="button" onClick={() => { setMovementResult(null); setMovementRetry(v => v + 1); }} className="min-h-11 rounded-lg border border-border bg-card px-4 text-sm font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring">إعادة تحميل الحركات</button>
            </div>}
            {(movementsLoading || movementsData) && (
              <TreasuryMovementsTable
                movements={movementsData?.movements ?? []}
                pagination={movementsData?.pagination ?? { page: movementsPage, pageSize: 50, total: 0, totalPages: 0 }}
                loading={movementsLoading}
                onPageChange={setMovementsPage}
              />
            )}
          </>
        )}

        {/* ── Empty state ── */}
        {!invalidRange && !loading && !error && !treasuryData && !hasSelection && (
          <div className="bg-card border border-border rounded-2xl p-12">
            <div className="flex flex-col items-center justify-center gap-4">
              <div className="p-4 bg-muted rounded-full">
                <Lock className="h-12 w-12 text-muted-foreground" />
              </div>
              <div className="text-center">
                <h3 className="text-lg font-semibold mb-2 text-foreground">اختر يوم لعرض البيانات</h3>
                <p className="text-sm text-muted-foreground">استخدم الفلاتر أعلاه لاختيار اليوم أو الفترة المطلوبة</p>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── Modals ── */}

      {detailsModal && (
        <PaymentMethodDetailsModal
          paymentMethodKey={detailsModal.paymentMethodKey}
          paymentMethodName={detailsModal.paymentMethodName}
          filters={filters}
          onClose={() => setDetailsModal(null)}
          canDelete={canDeleteMove}
        />
      )}

      {canAddPastRevenue && showPastIncomeModal && (
        <PastDateIncomeModal
          isOpen={showPastIncomeModal}
          onClose={() => setShowPastIncomeModal(false)}
          onIncomeComplete={handleReload}
          defaultDate={filters.dateTo || undefined}
          entryDateReadOnly={Boolean(filters.dateTo)}
          title="إضافة إيراد"
          subtitle="إضافة إيراد لتاريخ محدد"
        />
      )}

      {canAddPastExpense && showPastExpenseModal && (
        <PastDateExpenseModal
          isOpen={showPastExpenseModal}
          onClose={() => setShowPastExpenseModal(false)}
          onExpenseComplete={handleReload}
          defaultDate={filters.dateTo || undefined}
        />
      )}

      {canTransfer && showTransferModal && (
        <PastDateTransferModal
          isOpen={showTransferModal}
          onClose={() => setShowTransferModal(false)}
          onTransferComplete={() => { handleReload(); setShowTransferModal(false); }}
          defaultDate={filters.dateTo || undefined}
        />
      )}

      {canCloseDay && showClosePanel && treasuryData && (
        <TreasuryClosePanel
          paymentMethods={treasuryData.paymentMethods}
          newDay={filters.newDay!}
          shiftMoveId={filters.shiftMoveId || undefined}
          onClose={() => setShowClosePanel(false)}
          onSaved={handleReload}
        />
      )}

      {canCloseShift && showShiftClosePanel && activeShiftMoveId != null && (
        <ShiftCloseReconPanel
          shiftMoveId={activeShiftMoveId}
          shiftName={shift?.ShiftName || currentDayShift?.currentShift?.shiftName}
          onClose={() => setShowShiftClosePanel(false)}
          onClosed={() => void handleShiftClosed()}
        />
      )}
    </div>
  );
}
