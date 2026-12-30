'use client';

import { useState, useEffect } from 'react';
import { Lock, X, AlertTriangle, CheckCircle, Loader2 } from 'lucide-react';
import { TREASURY_BRANCH_MISMATCH } from '@/lib/treasury/expectedBranch';
import TreasuryDailyIncomeSources from '@/components/treasury/TreasuryDailyIncomeSources';
import type { CloseReconciliationMethod } from '@/lib/treasury/verifyCloseReconciliation';
import type {
  DailyTreasuryData,
  PaymentMethodBreakdown,
  ReconciliationInput,
  VarianceStatus,
} from '@/lib/types/treasury';

export interface ShiftCloseReconPanelProps {
  /** Optional preloaded breakdown; panel still refreshes for the shift. */
  paymentMethods?: PaymentMethodBreakdown[];
  shiftMoveId: number;
  expectedBranchId?: number;
  onBranchMismatch?: () => void;
  shiftName?: string;
  onClose: () => void;
  onClosed: () => void;
}

const VARIANCE_THRESHOLD = 50;
const EMPTY_METHODS: CloseReconciliationMethod[] = [];

export default function ShiftCloseReconPanel({
  paymentMethods: _reportedMethods,
  shiftMoveId,
  expectedBranchId,
  onBranchMismatch,
  shiftName,
  onClose,
  onClosed,
}: ShiftCloseReconPanelProps) {
  const [loadedMethods, setPaymentMethods] = useState<CloseReconciliationMethod[]>([]);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [scopeReady, setScopeReady] = useState<string | null>(null);
  const scope = `${expectedBranchId ?? ''}:${shiftMoveId}`;
  const paymentMethods = scopeReady === scope ? loadedMethods : undefined;
  const visibleMethods = paymentMethods ?? EMPTY_METHODS;
  const [income, setIncome] = useState<{ sources: DailyTreasuryData['incomeSources']; total: number } | null>(null);
  const [countedAmounts, setCountedAmounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [variances, setVariances] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingSummary(true);
      setIncome(null);
      setScopeReady(null);
      setError(null);
      try {
        const res = await fetch(
          `/api/treasury/daily-summary?shiftMoveId=${encodeURIComponent(String(shiftMoveId))}&includeIncomeSources=1${expectedBranchId == null ? '' : `&expectedBranchId=${expectedBranchId}`}`,
          { cache: 'no-store' },
        );
        if (cancelled) return;
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          if (!cancelled && res.status === 409 && err.code === TREASURY_BRANCH_MISMATCH) onBranchMismatch?.();
          throw new Error(err.error || 'فشل تحميل ملخص الوردية');
        }
        const data: DailyTreasuryData = await res.json();
        if (cancelled) return;
        const physical=await fetch('/api/treasury/reconciliation-preview?shiftMoveId='+encodeURIComponent(String(shiftMoveId))+(expectedBranchId==null?'':'&expectedBranchId='+expectedBranchId),{cache:'no-store'});
        if(cancelled)return;
        const proof=await physical.json();
        if(!physical.ok){
          if(physical.status===409&&proof.code===TREASURY_BRANCH_MISMATCH)onBranchMismatch?.();
          throw new Error(proof.error||'فشل تحميل الحركات الفعلية للوردية');
        }
        if(proof.basis!=='physical_signed_movements'||proof.shiftMoveId!==shiftMoveId||(expectedBranchId!=null&&proof.branchId!==expectedBranchId)||!Array.isArray(proof.paymentMethods))throw new Error('تعذر إثبات الحركات الفعلية للوردية');
        const methods:CloseReconciliationMethod[]=proof.paymentMethods;
        setPaymentMethods(methods);
        setIncome({ sources: data.incomeSources, total: data.summary.totalInflow });
        const initial: Record<string, string> = {};
        methods.forEach((pm) => {
          initial[pm.paymentMethodKey] = pm.net.toFixed(2);
        });
        setCountedAmounts(initial);
        setScopeReady(scope);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'فشل تحميل ملخص الوردية');
        }
      } finally {
        if (!cancelled) setLoadingSummary(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shiftMoveId, expectedBranchId, onBranchMismatch, scope]);

  useEffect(() => {
    const next: Record<string, number> = {};
    visibleMethods.forEach((pm) => {
      const counted = parseFloat(countedAmounts[pm.paymentMethodKey] || '0');
      next[pm.paymentMethodKey] = counted - pm.net;
    });
    setVariances(next);
  }, [countedAmounts, visibleMethods]);

  const formatCurrency = (amount: number) =>
    new Intl.NumberFormat('ar-EG-u-nu-latn', {
      style: 'decimal',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount) + ' ج.م';

  const getVarianceStatus = (variance: number, systemAmount: number): VarianceStatus => {
    const absVariance = Math.abs(variance);
    const percentage = systemAmount !== 0 ? (absVariance / Math.abs(systemAmount)) * 100 : 0;
    if (absVariance <= VARIANCE_THRESHOLD) return 'acceptable';
    if (systemAmount !== 0 && percentage <= 5) return 'warning';
    return 'critical';
  };

  const getVarianceBadge = (variance: number, systemAmount: number) => {
    const status = getVarianceStatus(variance, systemAmount);
    if (status === 'acceptable') {
      return (
        <div className="flex items-center gap-1.5 px-2 py-1 bg-success-soft text-success border border-success/20 rounded-full text-xs font-medium">
          <CheckCircle className="h-3 w-3" />
          متطابق
        </div>
      );
    }
    if (status === 'warning') {
      return (
        <div className="flex items-center gap-1.5 px-2 py-1 bg-warning-soft text-warning border border-warning/20 rounded-full text-xs font-medium">
          <AlertTriangle className="h-3 w-3" />
          فرق بسيط
        </div>
      );
    }
    return (
      <div className="flex items-center gap-1.5 px-2 py-1 bg-destructive-soft text-destructive border border-destructive/20 rounded-full text-xs font-medium">
        <AlertTriangle className="h-3 w-3" />
        فرق كبير
      </div>
    );
  };

  async function submitClose() {
    if (scopeReady !== scope) return;
    setSaving(true);
    setError(null);
    try {
      const reconciliations: ReconciliationInput[] = visibleMethods.map((pm) => ({
        paymentMethodId: pm.paymentMethodId,
        systemAmount: pm.net,
        countedAmount: parseFloat(countedAmounts[pm.paymentMethodKey] || '0'),
        notes: notes[pm.paymentMethodKey] || undefined,
      }));

      const endpoint = '/api/treasury/shift-reconciliation' + (expectedBranchId == null ? '' : `?expectedBranchId=${expectedBranchId}`);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shiftMoveId, reconciliations }),
      });
      const result = await response.json();
      if (response.status === 409 && result.code === TREASURY_BRANCH_MISMATCH) onBranchMismatch?.();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'فشل تقفيل الوردية');
      }

      onClosed();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      setSaving(false);
    }
  }

  const totalSystemAmount = visibleMethods.reduce((sum, pm) => sum + pm.net, 0);
  const totalCountedAmount = visibleMethods.reduce(
    (sum, pm) => sum + parseFloat(countedAmounts[pm.paymentMethodKey] || '0'),
    0,
  );
  const totalVariance = totalCountedAmount - totalSystemAmount;
  const busy = saving || loadingSummary || scopeReady !== scope;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-gradient-to-br from-card to-card border border-border rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-hidden">
        <div className="flex items-center justify-between p-6 border-b border-border">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-warning-soft rounded-xl">
              <Lock className="h-5 w-5 text-warning" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-foreground">تقفيل الوردية</h2>
              <p className="text-sm text-muted-foreground">
                راجع المبالغ ثم اقفل الوردية
                {shiftName ? ` — ${shiftName}` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-2 hover:bg-muted rounded-lg transition-colors disabled:opacity-50"
          >
            <X className="h-5 w-5 text-muted-foreground" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto max-h-[calc(90vh-220px)]">
          {error && (
            <div className="mb-4 p-4 bg-destructive-soft border border-destructive/20 rounded-xl text-destructive text-sm">
              {error}
            </div>
          )}

          {!loadingSummary && scopeReady === scope && income && <div className="mb-4"><TreasuryDailyIncomeSources {...income} /></div>}

          {loadingSummary ? (
            <div className="flex flex-col items-center justify-center gap-3 py-12 text-muted-foreground">
              <Loader2 className="h-8 w-8 animate-spin text-warning" />
              جاري تحميل ملخص الوردية...
            </div>
          ) : visibleMethods.length === 0 ? (
            <div className="p-4 bg-muted border border-border rounded-xl text-foreground text-sm">
              لا توجد حركات مالية في هذه الوردية. يمكنك تقفيلها مباشرة.
            </div>
          ) : (
            <div className="space-y-4">
              {visibleMethods.map((pm) => {
                const variance = variances[pm.paymentMethodKey] || 0;
                return (
                  <div
                    key={pm.paymentMethodKey}
                    className="bg-muted border border-border rounded-xl p-4"
                  >
                    <div className="flex items-center justify-between mb-4">
                      <h3 className="text-lg font-bold text-foreground">{pm.paymentMethodName}</h3>
                      {getVarianceBadge(variance, pm.net)}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-1 gap-3 min-[480px]:grid-cols-3 sm:gap-4 mb-4">
                      <div>
                        <label className="block text-xs text-muted-foreground font-medium mb-2">
                          صافي الحركة الفعلية (النظام)
                        </label>
                        <div className="bg-muted border border-border rounded-lg px-3 py-2">
                          <span className="text-sm font-bold text-foreground">{formatCurrency(pm.net)}</span>
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs text-muted-foreground font-medium mb-2">
                          العد الفعلي
                        </label>
                        <input
                          type="number" inputMode="decimal"
                          step="0.01"
                          value={countedAmounts[pm.paymentMethodKey] || ''}
                          onChange={(e) =>
                            setCountedAmounts((prev) => ({
                              ...prev,
                              [pm.paymentMethodKey]: e.target.value,
                            }))
                          }
                          disabled={busy}
                          className="w-full bg-muted border border-border rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-warning/50 transition-colors disabled:opacity-50"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-muted-foreground font-medium mb-2">الفرق</label>
                        <div
                          className={`border rounded-lg px-3 py-2 ${
                            Math.abs(variance) <= VARIANCE_THRESHOLD
                              ? 'bg-success-soft border-success/10'
                              : 'bg-destructive-soft border-destructive/10'
                          }`}
                        >
                          <span
                            className={`text-sm font-bold ${
                              Math.abs(variance) <= VARIANCE_THRESHOLD
                                ? 'text-success'
                                : 'text-destructive'
                            }`}
                          >
                            {variance >= 0 ? '+' : ''}
                            {formatCurrency(variance)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-muted-foreground font-medium mb-2">
                        ملاحظات (اختياري)
                      </label>
                      <input
                        type="text"
                        placeholder="أضف ملاحظة إذا كان هناك فرق..."
                        value={notes[pm.paymentMethodKey] || ''}
                        onChange={(e) =>
                          setNotes((prev) => ({
                            ...prev,
                            [pm.paymentMethodKey]: e.target.value,
                          }))
                        }
                        disabled={busy}
                        className="w-full bg-muted border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder-muted-foreground focus:outline-none focus:border-warning/50 transition-colors disabled:opacity-50"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!loadingSummary && visibleMethods.length > 0 && (
            <div className="mt-6 bg-muted border border-border rounded-xl p-4">
              <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-3 sm:gap-4">
                <div>
                  <span className="text-xs text-muted-foreground block mb-1">إجمالي صافي الحركة الفعلية</span>
                  <span className="text-lg font-bold text-foreground">
                    {formatCurrency(totalSystemAmount)}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-muted-foreground block mb-1">إجمالي العد</span>
                  <span className="text-lg font-bold text-foreground">
                    {formatCurrency(totalCountedAmount)}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-muted-foreground block mb-1">الفرق الكلي</span>
                  <span
                    className={`text-lg font-bold ${
                      Math.abs(totalVariance) <= VARIANCE_THRESHOLD
                        ? 'text-success'
                        : 'text-destructive'
                    }`}
                  >
                    {totalVariance >= 0 ? '+' : ''}
                    {formatCurrency(totalVariance)}
                  </span>
                </div>
              </div>
            </div>
          )}

          <p className="mt-4 text-xs text-muted-foreground">
            يمكنك تقفيل الوردية حتى لو كان هناك فرق — الملاحظة اختيارية. السالب يعني أن الصادر أكبر من الوارد.
          </p>
        </div>

        <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-3 p-6 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 bg-muted text-muted-foreground border border-border rounded-xl text-sm font-medium hover:bg-accent transition-colors disabled:opacity-50"
          >
            إلغاء
          </button>
          <button
            type="button"
            onClick={() => void submitClose()}
            disabled={busy}
            className="flex items-center justify-center gap-2 px-4 py-2 bg-muted text-foreground border border-border rounded-xl text-sm font-medium hover:bg-accent transition-colors disabled:opacity-50"
          >
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                جاري التقفيل...
              </>
            ) : (
              'قفل الوردية على أي حال'
            )}
          </button>
          <button
            type="button"
            onClick={() => void submitClose()}
            disabled={busy}
            className="flex items-center justify-center gap-2 px-4 py-2 bg-warning-soft text-warning border border-warning/30 rounded-xl text-sm font-medium hover:bg-warning/10 transition-colors disabled:opacity-50"
          >
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                جاري التقفيل...
              </>
            ) : (
              <>
                <Lock className="h-4 w-4" />
                قفل الوردية
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
