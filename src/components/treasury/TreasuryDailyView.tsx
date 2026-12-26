'use client';
import TreasuryInvoiceCorrectionReport from './TreasuryInvoiceCorrectionReport';
import { canReadInvoiceCorrectionAudit } from '@/lib/treasury/invoiceCorrectionAudit';


/**
 * TreasuryDailyView — shared view for /treasury/daily (admin) and /cashier/treasury/daily (cashier).
 *
 * Cashier view is read-only.
 * Scope can be tightened to current user/shift if needed by passing userId filter.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Loader2, Lock, Calculator, ArrowRightLeft, TrendingUp, TrendingDown, ChevronDown } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import PageHeader from '@/components/shared/PageHeader';
import TreasuryFiltersBar from '@/components/treasury/TreasuryFiltersBar';
import TreasuryKpiCards from '@/components/treasury/TreasuryKpiCards';
import { resolveAdjustedTreasuryPresentation } from '@/lib/treasury/dailyPresentedTransfers';
import TreasuryDailyIncomeSources from '@/components/treasury/TreasuryDailyIncomeSources';
import TreasuryUntypedInvoiceEvidence from '@/components/treasury/TreasuryUntypedInvoiceEvidence';
import TreasuryHoldBreakdown from '@/components/treasury/TreasuryHoldBreakdown';
import PaymentMethodBreakdownTable from '@/components/treasury/PaymentMethodBreakdownTable';
import TreasuryMovementsTable from '@/components/treasury/TreasuryMovementsTable';
import TreasuryClosePanel from '@/components/treasury/TreasuryClosePanel';
import ShiftCloseReconPanel from '@/components/treasury/ShiftCloseReconPanel';
import FinancialClassificationPanel from '@/components/reports/FinancialClassificationPanel';
import { useSession } from '@/hooks/useSession';
import { TREASURY_BRANCH_MISMATCH, TREASURY_BRANCH_MISMATCH_MESSAGE } from '@/lib/treasury/expectedBranch';
import { isTreasuryInvoiceEvidenceRole } from '@/lib/treasury/incomeBreakdown';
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

// ── Component ─────────────────────────────────────────────────────────────────

/** A soft branch switch must discard financial figures and any open close panel. */
export default function TreasuryDailyView(props: TreasuryDailyViewProps) {
  const { viewBranch, activeBranch } = useSession();
  const branchId = viewBranch?.branchId ?? activeBranch?.branchId;
  if (branchId == null) return null;
  return <TreasuryDailyBranchView key={branchId} {...props} branchId={branchId} />;
}

function TreasuryDailyBranchView({
  branchId,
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
}: TreasuryDailyViewProps & { branchId: number }) {
  const searchParams = useSearchParams();
  const managerClosingDate =
    searchParams.get('managerClosing') === '1' &&
    /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('date') || '')
      ? searchParams.get('date')
      : null;
  const { shift, refresh, access, operationalBranch } = useSession();
  const canShowInvoiceEvidence = canCloseDay && access && !access.isPartnerOnly &&
    isTreasuryInvoiceEvidenceRole(access) && (access.isSuperAdmin || access.allowedPagePaths.includes('/treasury/daily'));
  const canShowProfessionalGroups = Boolean(canShowInvoiceEvidence);
  const canShowEmployeeOpening = Boolean(canShowProfessionalGroups && access &&
    (access.isSuperAdmin || access.allowedPagePaths.includes('/admin/hr')));
  const [treasuryData,    setTreasuryData]    = useState<DailyTreasuryData | null>(null);
  const [loadedSummaryQuery, setLoadedSummaryQuery] = useState<string | null>(null);
  const [summaryRevision, setSummaryRevision] = useState(0);
  const [movementsData,   setMovementsData]   = useState<TreasuryMovementsResponse | null>(null);
  const [currentDayShift, setCurrentDayShift] = useState<CurrentDayShift | null>(null);
  const [loading,         setLoading]         = useState(false);
  const [movementsLoading,setMovementsLoading]= useState(false);
  const [error,           setError]           = useState<string | null>(null);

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

  const [filters, setFilters] = useState<{
    newDay: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    shiftMoveId: number | null;
    userId: number | null;
  }>({ newDay: null, dateFrom: null, dateTo: null, shiftMoveId: null, userId: null });

  const summaryRequest = useRef<AbortController | null>(null);
  const movementsRequest = useRef<AbortController | null>(null);

  const rejectedBranch = useRef(false);
  const rejectBranch = useCallback(() => {
    rejectedBranch.current = true;
    summaryRequest.current?.abort();
    movementsRequest.current?.abort();
    setTreasuryData(null);
    setLoadedSummaryQuery(null);
    setMovementsData(null);
    setCurrentDayShift(null);
    setLoading(false);
    setMovementsLoading(false);
    setShowClosePanel(false);
    setShowShiftClosePanel(false);
    setShowTransferModal(false);
    setShowPastIncomeModal(false);
    setShowPastExpenseModal(false);
    setDetailsModal(null);
    setError(TREASURY_BRANCH_MISMATCH_MESSAGE);
  }, []);

  // ── Data loading ────────────────────────────────────────────────────────────

  const loadCurrentDayShift = async (signal: AbortSignal) => {
    try {
      const res = await fetch(`/api/treasury/current?expectedBranchId=${branchId}`, { signal, cache: 'no-store' });
      if (signal.aborted || rejectedBranch.current) return;
      if (res.status === 409) { rejectBranch(); return; }
      if (res.ok) {
        const data: CurrentDayShift = await res.json();
        if (signal.aborted) return;
        setCurrentDayShift(data);
        const preferredShiftId =
          defaultShiftMoveId ??
          shift?.ID ??
          data.currentShift?.shiftMoveId ??
          null;
        setFilters((prev) => ({
          ...prev,
          newDay: prev.dateFrom || prev.dateTo ? null : prev.newDay ?? managerClosingDate ?? data.currentDay?.newDay ?? null,
          ...(canCloseShift && preferredShiftId != null
            ? { shiftMoveId: preferredShiftId }
            : {}),
        }));
      }
    } catch (err) {
      if (!signal.aborted) console.error('Failed to load current day/shift:', err);
    }
  };

  const loadTreasuryData = useCallback(async () => {
    if (rejectedBranch.current) return;
    summaryRequest.current?.abort();
    const request = new AbortController();
    summaryRequest.current = request;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (filters.newDay       !== null) params.append('newDay',      filters.newDay.toString());
      if (filters.dateFrom)              params.append('dateFrom',    filters.dateFrom);
      if (filters.dateTo)                params.append('dateTo',      filters.dateTo);
      if (filters.shiftMoveId  !== null) params.append('shiftMoveId', filters.shiftMoveId.toString());
      if (filters.userId       !== null) params.append('userId',      filters.userId.toString());

      params.set('includeIncomeSources', '1');
      params.set('includeMovementTotals', '1');
      params.set('expectedBranchId', String(branchId));
      if (canShowEmployeeOpening) params.set('includeEmployeeFundingOpening', '1');
      if (canShowProfessionalGroups) {
        params.set('includeProfessionalIncomeGroups', '1');
      }
      const res = await fetch(`/api/treasury/daily-summary?${params}`, { signal: request.signal, cache: 'no-store' });
      if (request.signal.aborted) return;
      if (!res.ok) {
        const err = await res.json();
        if (!request.signal.aborted && res.status === 409 && err.code === TREASURY_BRANCH_MISMATCH) {
          rejectBranch(); return;
        }
        throw new Error(err.error || 'فشل تحميل بيانات الخزنة');
      }
      const data = await res.json();
      if (!request.signal.aborted) {
        setTreasuryData(data);
        setLoadedSummaryQuery(params.toString());
        setSummaryRevision(revision => revision + 1);
      }
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [filters, branchId, canShowProfessionalGroups, canShowEmployeeOpening, rejectBranch]);

  const loadMovements = useCallback(async (page: number) => {
    if (rejectedBranch.current) return;
    movementsRequest.current?.abort();
    const request = new AbortController();
    movementsRequest.current = request;
    setMovementsLoading(true);
    try {
      const params = new URLSearchParams();
      if (filters.newDay       !== null) params.append('newDay',      filters.newDay.toString());
      if (filters.dateFrom)              params.append('dateFrom',    filters.dateFrom);
      if (filters.dateTo)                params.append('dateTo',      filters.dateTo);
      if (filters.shiftMoveId  !== null) params.append('shiftMoveId', filters.shiftMoveId.toString());
      if (filters.userId       !== null) params.append('userId',      filters.userId.toString());
      params.append('page',     page.toString());
      params.append('pageSize', '50');
      params.set('groupInternalTransfers', '1');
      params.set('expectedBranchId', String(branchId));

      const res = await fetch(`/api/treasury/movements?${params}`, { signal: request.signal, cache: 'no-store' });
      if (request.signal.aborted) return;
      if (res.status === 409) { rejectBranch(); return; }
      if (res.ok) {
        const data = await res.json();
        if (!request.signal.aborted) setMovementsData(data);
      }
    } catch (err) {
      if (!request.signal.aborted) console.error('Failed to load movements:', err);
    } finally {
      if (!request.signal.aborted) setMovementsLoading(false);
    }
  }, [filters, branchId, rejectBranch]);

  useEffect(() => {
    const request = new AbortController();
    void loadCurrentDayShift(request.signal);
    return () => request.abort();
    // Branch-scoped remount resets the initialization and closes stale dialogs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (filters.newDay !== null || filters.dateFrom !== null || filters.dateTo !== null) {
      void loadTreasuryData();
    }
    return () => summaryRequest.current?.abort();
  }, [filters, loadTreasuryData]);

  useEffect(() => {
    if (filters.newDay !== null || filters.dateFrom !== null || filters.dateTo !== null) {
      void loadMovements(movementsPage);
    }
    return () => movementsRequest.current?.abort();
  }, [movementsPage, filters.newDay, filters.dateFrom, filters.dateTo, loadMovements]);

  // ── Handlers ────────────────────────────────────────────────────────────────

  const handleFilterChange = (newFilters: typeof filters) => {
    if (Object.keys(filters).every(key => newFilters[key as keyof typeof filters] === filters[key as keyof typeof filters])) return;
    summaryRequest.current?.abort();
    movementsRequest.current?.abort();
    setTreasuryData(null);
    setLoadedSummaryQuery(null);
    setMovementsData(null);
    setShowClosePanel(false);
    setDetailsModal(null);
    setFilters(newFilters);
    setMovementsPage(1);
  };

  const handleReload = () => {
    loadTreasuryData();
    loadMovements(movementsPage);
    setHoldReloadSignal((s) => s + 1);
  };

  const untypedAmount = treasuryData?.incomeSources?.find(source => source.key === 'assigned-untyped')?.amount;
  const canCompareInvoices = canShowInvoiceEvidence
    && (access?.isSuperAdmin || access?.allowedPagePaths.includes('/admin/reports/employee-services'));
  const receiptAuditQuery = canShowInvoiceEvidence && loadedSummaryQuery ? (() => {
    const params = new URLSearchParams(loadedSummaryQuery);
    for (const key of ['includeIncomeSources', 'includeMovementTotals', 'includeProfessionalIncomeGroups', 'expectedBranchId']) params.delete(key);
    if (!(params.has('dateFrom') && params.has('dateTo')) && !params.has('newDay')) return null;
    return params.toString();
  })() : null;
  const reconciliationQuery = canCompareInvoices && loadedSummaryQuery ? (() => {
    const params = new URLSearchParams(loadedSummaryQuery);
    params.delete('includeIncomeSources');
    params.delete('includeMovementTotals');
    params.delete('includeProfessionalIncomeGroups');
    params.delete('expectedBranchId');
    const from = params.get('dateFrom');
    const to = params.get('dateTo');
    const day = params.get('newDay');
    if (!from && !to && day) {
      params.set('dateFrom', day);
      params.set('dateTo', day);
      params.set('cashDateBasis', 'business-day');
    } else if (!from || !to) return null;
    return params.toString();
  })() : null;


  const hasAdminActions =
    (canCloseDay || canTransfer || canAddPastRevenue || canAddPastExpense) &&
    !loading && !error && treasuryData &&
    treasuryData.paymentMethods.length > 0;

  const activeShiftMoveId = canCloseShift
    ? (shift?.ID ?? defaultShiftMoveId ?? null)
    : (filters.shiftMoveId ??
      defaultShiftMoveId ??
      shift?.ID ??
      currentDayShift?.currentShift?.shiftMoveId ??
      null);

  const canShowShiftClose = canCloseShift && currentDayShift != null && !error && activeShiftMoveId != null &&
    (operationalBranch != null
      ? operationalBranch.branchId === branchId
      : currentDayShift.currentShift?.shiftMoveId === activeShiftMoveId);
  const exactDayCloseScope = Boolean(filters.newDay) && !filters.dateFrom && !filters.dateTo &&
    filters.shiftMoveId == null && filters.userId == null;
  const canOpenDayClose = exactDayCloseScope && Boolean(loadedSummaryQuery) && !loading && !error;

  const handleShiftClosed = async () => {
    await refresh();
    handleReload();
    onShiftClosed?.();
  };

  const adjustedPresentation = resolveAdjustedTreasuryPresentation(treasuryData?.movementTotals,
    treasuryData?.incomeSources, canShowProfessionalGroups ? treasuryData?.professionalIncomeSources : undefined);
  const fmt = (n: number) =>
    new Intl.NumberFormat('ar-EG-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="min-h-full bg-background p-3 sm:p-6">
      <div className="max-w-7xl mx-auto space-y-6">

        {/* ── Header ── */}
        <PageHeader title={pageTitle} description={pageSubtitle} icon={<Calculator />} eyebrow="الإدارة المالية">

          {(hasAdminActions || canShowShiftClose) && (
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              {/* Rare past-date entries demoted to one overflow menu; closing stays the sole primary. */}
              {(canAddPastRevenue || canAddPastExpense || canTransfer) && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      data-drvo-tour="treasury-expense"
                      className="flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-muted px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground sm:min-h-0 sm:px-4 sm:text-sm"
                      aria-haspopup="menu"
                    >
                      <span className="hidden sm:inline">حركة بتاريخ سابق</span>
                      <span className="sm:hidden">حركة سابقة</span>
                      <ChevronDown className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-[220px]">
                    {canAddPastRevenue && (
                      <DropdownMenuItem onClick={() => setShowPastIncomeModal(true)}>
                        <TrendingUp className="ms-2 h-4 w-4 text-success" aria-hidden />
                        اضافه ايراد في يوم سابق
                      </DropdownMenuItem>
                    )}
                    {canAddPastExpense && (
                      <DropdownMenuItem onClick={() => setShowPastExpenseModal(true)}>
                        <TrendingDown className="ms-2 h-4 w-4 text-destructive" aria-hidden />
                        اضافه مصروف في يوم سابق
                      </DropdownMenuItem>
                    )}
                    {canTransfer && (
                      <DropdownMenuItem onClick={() => setShowTransferModal(true)}>
                        <ArrowRightLeft className="ms-2 h-4 w-4 text-info" aria-hidden />
                        تحويل في يوم سابق
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {canCloseDay && (
                <button
                  onClick={() => setShowClosePanel(true)}
                  disabled={!canOpenDayClose}
                  aria-describedby={!exactDayCloseScope ? 'treasury-day-close-scope-help' : undefined}
                  className="flex min-h-11 items-center gap-1.5 rounded-xl border border-warning/40 bg-warning px-4 py-2 text-xs font-bold text-warning-foreground shadow-sm transition-colors hover:bg-warning/90 sm:min-h-0 sm:gap-2 sm:text-sm"
                >
                  <Lock className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden />
                  قفل اليوم
                </button>
              )}
              {canShowShiftClose && (
                <button
                  onClick={() => setShowShiftClosePanel(true)}
                  className="flex min-h-11 items-center gap-1.5 rounded-xl border border-warning/40 bg-warning px-4 py-2 text-xs font-bold text-warning-foreground shadow-sm transition-colors hover:bg-warning/90 sm:min-h-0 sm:gap-2 sm:text-sm"
                >
                  <Lock className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden />
                  تقفيل الوردية
                </button>
              )}
            </div>
          )}
        </PageHeader>

        {/* ── Filters ── */}
        <TreasuryFiltersBar
          initialBusinessDay={managerClosingDate}
          onFilterChange={handleFilterChange}
          currentDay={currentDayShift?.currentDay || null}
          currentShift={currentDayShift?.currentShift || null}
        />

        {canCloseDay && treasuryData && !exactDayCloseScope && (
          <p id="treasury-day-close-scope-help" className="text-sm text-muted-foreground">
            لقفل اليوم اختار يوم عمل واحد، وشيل فلاتر الفترة والوردية والمستخدم علشان تظهر كل حركات الفرع في اليوم ده.
          </p>
        )}

        {canCloseDay && access && canReadInvoiceCorrectionAudit(access) && (
          <TreasuryInvoiceCorrectionReport key={branchId} branchId={branchId} />
        )}

        {receiptAuditQuery && (
          <Link className="inline-block text-sm text-primary underline" href={'/treasury/daily/receipt-audit?' + receiptAuditQuery}>
            مراجعة إيصالات الخزنة
          </Link>
        )}

        {reconciliationQuery && (
          <Link className="inline-block text-sm text-primary underline" href={'/treasury/daily/invoice-reconciliation?' + reconciliationQuery}>
            مطابقة الفواتير والخزنة
          </Link>
        )}

        {/* ── Error ── */}
        {error && (
          <div className="bg-destructive-soft border border-destructive/20 rounded-2xl p-6">
            <p className="text-destructive">{error}</p>
          </div>
        )}

        {/* ── Loading ── */}
        {loading && !treasuryData && (
          <div className="bg-card border border-border rounded-2xl p-12">
            <div className="flex flex-col items-center justify-center gap-4">
              <Loader2 className="h-12 w-12 animate-spin text-warning" />
              <p className="text-muted-foreground">جاري تحميل بيانات الخزنة...</p>
            </div>
          </div>
        )}

        {/* ── Content ── */}
        {!loading && !error && treasuryData && (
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
                        <p className="text-[10px] sm:text-xs text-muted-foreground mt-0.5">الوارد ناقص الصادر عبر كل طرق الدفع. الرقم من غير رصيد أول الفترة، ومش ربح محاسبي.</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-center sm:justify-end gap-3 sm:gap-5">
                      {treasuryData.paymentMethods.map((pm) => (
                        <div key={pm.paymentMethodId} className="text-center min-w-[50px] sm:min-w-[60px]">
                          <p className="text-[10px] sm:text-[11px] text-muted-foreground mb-0.5 truncate max-w-[70px] sm:max-w-[80px]">{pm.paymentMethodName}</p>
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

            <TreasuryHoldBreakdown filters={filters} reloadSignal={holdReloadSignal}
              expectedBranchId={branchId} onBranchMismatch={rejectBranch} />

            {canShowEmployeeOpening && loadedSummaryQuery && !loading && !error && treasuryData.monthlyEmployeeFundingOpening !== undefined && (() => {
              const opening = treasuryData.monthlyEmployeeFundingOpening;
              const toCents = (amount: number) => Math.round(amount * 100);
              if (!opening || opening.status !== 'verified' ||
                  toCents(opening.actualInflow) !== toCents(treasuryData.summary.totalInflow) ||
                  toCents(opening.actualOutflow) !== toCents(treasuryData.summary.totalOutflow)) {
                return <p className="text-sm text-muted-foreground">تعذر توثيق تمويل الموظفين المرحّل؛ أرقام الحركات لم تتغير.</p>;
              }
              const actualIncoming = adjustedPresentation?.totals.totalInflow ?? treasuryData.summary.totalInflow;
              const actualOutgoing = adjustedPresentation?.totals.totalOutflow ?? treasuryData.summary.totalOutflow;
              return <section aria-label="تمويل الموظفين المرحّل" className="rounded-xl border border-info/30 bg-info-soft p-3 sm:p-4">
                <h2 className="font-semibold text-info">تمويل الموظفين المرحّل</h2>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2 text-sm">
                  <dt>تمويل موظفين مرحّل (رصيد أول الشهر)</dt><dd className="font-semibold tabular-nums">{fmt(opening.openingEmployeeFunding)} ج.م</dd>
                  {opening.productOpeningStatus==='verified'&&<><dt>مستحق تارجت منتجات مرحّل</dt><dd className="font-semibold tabular-nums">{fmt(opening.openingProductTargetFunding??0)} ج.م</dd></>}
                  {opening.productOpeningStatus==='review'&&<><dt>مستحق تارجت منتجات مرحّل</dt><dd className="text-warning">يحتاج مراجعة؛ الموارد المعروضة لا تشمل المبلغ غير المثبت</dd></>}
                  <dt>وارد حركات الفترة</dt><dd className="tabular-nums">{fmt(actualIncoming)} ج.م</dd>
                  <dt className="font-semibold">إجمالي موارد الشهر قبل الصرف</dt><dd className="font-bold tabular-nums">{fmt((toCents(opening.openingEmployeeFunding)+toCents(opening.openingProductTargetFunding??0)+toCents(actualIncoming))/100)} ج.م</dd>
                  <dt>صادر حركات الفترة</dt><dd className="tabular-nums">{fmt(actualOutgoing)} ج.م</dd>
                  <dt className="font-semibold">المتبقي في عرض الموارد بعد الصرف</dt><dd className="font-bold tabular-nums">{fmt((toCents(opening.openingEmployeeFunding)+toCents(opening.openingProductTargetFunding??0)+toCents(actualIncoming)-toCents(actualOutgoing))/100)} ج.م</dd>
                </dl>
                <p className="mt-2 text-xs text-muted-foreground">التمويل المرحّل من دفتر الموظفين وليس إيراد الشركة أو حركة نقدية جديدة؛ لا يُضاف إلى طرق الدفع ولا إلى قفل اليوم. <Link href="/admin/hr?tab=employee-ledger" className="underline">دفتر الموظفين</Link></p>
              </section>;
            })()}

            <TreasuryKpiCards summary={adjustedPresentation ? {
              ...treasuryData.summary, totalInflow: adjustedPresentation.totals.totalInflow,
              totalOutflow: adjustedPresentation.totals.totalOutflow,
            } : treasuryData.summary} loading={loading}
              internalTransferAmount={adjustedPresentation?.totals.internalTransferAmount} />
            {treasuryData.movementTotals && !adjustedPresentation && <p className="text-xs text-muted-foreground">
              تعذر مطابقة التحويلات مع تفاصيل الفترة. المعروض الإجماليات الخام زي ما هي.
            </p>}

            {canShowProfessionalGroups && treasuryData.incomeSources && !treasuryData.professionalIncomeSources && (
              <p className="text-sm text-muted-foreground">
                التصنيف التفصيلي الموثّق مش متاح للفترة دي. المعروض حركة الوارد، ومش كل بند فيها إيراد للمحل.
              </p>
            )}
            <TreasuryDailyIncomeSources sources={adjustedPresentation?.sources ?? treasuryData.incomeSources}
              total={adjustedPresentation?.totals.totalInflow ?? treasuryData.summary.totalInflow}
              rawTotalForPeriod={treasuryData.summary.totalInflow}
              professionalSources={adjustedPresentation?.professionalSources
                ?? (canShowProfessionalGroups ? treasuryData.professionalIncomeSources : undefined)}
              receiptAuditHref={receiptAuditQuery ? '/treasury/daily/receipt-audit?' + receiptAuditQuery : undefined}
              inlineReceipts={receiptAuditQuery ? { scope: receiptAuditQuery, branchId, revision: summaryRevision,
                excludeInternalPairs: Boolean(adjustedPresentation),
                allowParty: Boolean(access && (access.isSuperAdmin || access.allowedPagePaths.includes('/admin/hr'))) } : undefined}
              periodRequest={reconciliationQuery ? { query: reconciliationQuery, branchId, revision: summaryRevision } : undefined}>
              {canShowInvoiceEvidence && loadedSummaryQuery && untypedAmount != null && untypedAmount !== 0 && (
                <TreasuryUntypedInvoiceEvidence key={`${loadedSummaryQuery}:${untypedAmount}`}
                  query={loadedSummaryQuery} branchId={branchId} amount={untypedAmount} />
              )}
            </TreasuryDailyIncomeSources>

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

            {movementsData && (
              <TreasuryMovementsTable
                movements={movementsData.movements}
                pagination={movementsData.pagination}
                loading={movementsLoading}
                onPageChange={setMovementsPage}
              />
            )}
          </>
        )}

        {/* ── Empty state ── */}
        {!loading && !error && !treasuryData && filters.newDay === null && filters.dateFrom === null && filters.dateTo === null && (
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
          expectedBranchId={branchId}
          onBranchMismatch={rejectBranch}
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

      {canCloseDay && showClosePanel && canOpenDayClose && treasuryData && (
        <TreasuryClosePanel
          incomeSources={treasuryData.incomeSources}
          totalInflow={treasuryData.summary.totalInflow}
          paymentMethods={treasuryData.paymentMethods}
          newDay={filters.newDay!}
          expectedBranchId={branchId}
          onBranchMismatch={rejectBranch}
          onClose={() => setShowClosePanel(false)}
          onSaved={handleReload}
        />
      )}

      {canShowShiftClose && showShiftClosePanel && activeShiftMoveId != null && (
        <ShiftCloseReconPanel
          key={activeShiftMoveId}
          shiftMoveId={activeShiftMoveId}
          expectedBranchId={branchId}
          onBranchMismatch={rejectBranch}
          shiftName={shift?.ShiftName || currentDayShift?.currentShift?.shiftName}
          onClose={() => setShowShiftClosePanel(false)}
          onClosed={() => void handleShiftClosed()}
        />
      )}
    </div>
  );
}
