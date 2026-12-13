'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Lock, X, AlertTriangle, CheckCircle, Loader2, RefreshCw } from 'lucide-react';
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
  shiftName?: string;
  onClose: () => void;
  onClosed: () => void;
}

const VARIANCE_THRESHOLD = 50;

export default function ShiftCloseReconPanel({
  shiftMoveId,
  shiftName,
  onClose,
  onClosed,
}: ShiftCloseReconPanelProps) {
  const [attempt, setAttempt] = useState(0);
  const scope = useMemo(() => ({ shiftMoveId, attempt }), [shiftMoveId, attempt]);
  const [result, setResult] = useState<{ scope: typeof scope; methods: PaymentMethodBreakdown[] | null; error: string | null } | null>(null);
  const currentResult = result?.scope === scope ? result : null;
  const loadedMethods = currentResult?.methods ?? null;
  const paymentMethods = useMemo(() => loadedMethods ?? [], [loadedMethods]);
  const loadingSummary = !currentResult;
  const summaryError = currentResult?.error ?? null;
  const [countedAmounts, setCountedAmounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [variances, setVariances] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    const load = async () => {
      try {
        const res = await fetch(
          `/api/treasury/daily-summary?shiftMoveId=${encodeURIComponent(String(scope.shiftMoveId))}`,
          { signal: controller.signal, cache: 'no-store' },
        );
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || 'فشل تحميل ملخص الوردية');
        }
        const data: DailyTreasuryData = await res.json();
        if (!data || !Array.isArray(data.paymentMethods) || !data.paymentMethods.every(pm => pm && typeof pm.paymentMethodKey === 'string' && typeof pm.net === 'number' && Number.isFinite(pm.net))) {
          throw new Error('ملخص الوردية غير مكتمل');
        }
        if (controller.signal.aborted) return;
        const methods = data.paymentMethods.filter(pm => pm.paymentMethodId != null);
        const initial: Record<string, string> = {};
        methods.forEach(pm => { initial[pm.paymentMethodKey] = pm.net.toFixed(2); });
        setCountedAmounts(initial);
        setNotes({});
        setResult({ scope, methods, error: null });
      } catch (err) {
        if (!controller.signal.aborted) setResult({ scope, methods: null, error: err instanceof Error ? err.message : 'فشل تحميل ملخص الوردية' });
      }
    };
    void load();
    return () => controller.abort();
  }, [scope]);

  useEffect(() => {
    const next: Record<string, number> = {};
    paymentMethods.forEach((pm) => {
      const counted = parseFloat(countedAmounts[pm.paymentMethodKey] || '0');
      next[pm.paymentMethodKey] = counted - pm.net;
    });
    setVariances(next);
  }, [countedAmounts, paymentMethods]);

  const formatCurrency = (amount: number) =>
    new Intl.NumberFormat('ar-EG', {
      style: 'decimal',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount) + ' ج.م';

  const getVarianceStatus = (variance: number, systemAmount: number): VarianceStatus => {
    const absVariance = Math.abs(variance);
    const percentage = systemAmount !== 0 ? (absVariance / Math.abs(systemAmount)) * 100 : 0;
    if (absVariance <= VARIANCE_THRESHOLD) return 'acceptable';
    if (percentage <= 5) return 'warning';
    return 'critical';
  };

  const getVarianceBadge = (variance: number, systemAmount: number) => {
    const status = getVarianceStatus(variance, systemAmount);
    if (status === 'acceptable') {
      return (
        <div className="flex items-center gap-1.5 px-2 py-1 bg-success-soft text-success border border-success/20 rounded-full text-xs font-medium">
          <CheckCircle className="h-3 w-3" />
          {variance === 0 ? 'متطابق' : 'فرق ضمن الحد المقبول'}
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
    if (saveLock.current || !loadedMethods) return;
    if (paymentMethods.some(pm => !countedAmounts[pm.paymentMethodKey]?.trim() || !Number.isFinite(Number(countedAmounts[pm.paymentMethodKey])))) {
      setError('أدخل العد الفعلي لكل طريقة دفع، واكتب صفرًا إذا لم يوجد رصيد معدود.');
      return;
    }
    saveLock.current = true;
    setSaving(true);
    setError(null);
    try {
      const reconciliations: ReconciliationInput[] = paymentMethods.map((pm) => ({
        paymentMethodId: pm.paymentMethodId,
        systemAmount: pm.net,
        countedAmount: parseFloat(countedAmounts[pm.paymentMethodKey] || '0'),
        notes: notes[pm.paymentMethodKey] || undefined,
      }));

      const response = await fetch('/api/treasury/shift-reconciliation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shiftMoveId, reconciliations }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'فشل تقفيل الوردية');
      }

      onClosed();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  const totalSystemAmount = paymentMethods.reduce((sum, pm) => sum + pm.net, 0);
  const totalCountedAmount = paymentMethods.reduce(
    (sum, pm) => sum + parseFloat(countedAmounts[pm.paymentMethodKey] || '0'),
    0,
  );
  const totalVariance = totalCountedAmount - totalSystemAmount;
  const busy = saving || loadingSummary;
  const canSubmit = !busy && loadedMethods !== null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="shift-recon-title" className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border p-3 sm:p-5">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-warning-soft rounded-xl">
              <Lock className="h-5 w-5 text-warning" />
            </div>
            <div>
              <h2 id="shift-recon-title" className="text-lg font-bold text-foreground">تقفيل الوردية</h2>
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
            aria-label="إغلاق نافذة التقفيل" className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <X className="h-5 w-5 text-muted-foreground" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-5">
          {error && (
            <div role="alert" className="mb-4 p-4 bg-destructive-soft border border-destructive/20 rounded-xl text-destructive text-sm">
              {error}
            </div>
          )}

          {loadingSummary ? (
            <div role="status" aria-busy="true" className="flex flex-col items-center justify-center gap-3 py-12 text-muted-foreground">
              <Loader2 className="h-8 w-8 animate-spin text-warning" />
              جاري تحميل ملخص الوردية...
            </div>
          ) : summaryError ? (
            <div role="alert" className="space-y-3 rounded-lg border border-destructive/20 bg-destructive-soft p-3">
              <p className="text-sm text-destructive">{summaryError}</p>
              <button type="button" onClick={() => setAttempt(value => value + 1)} className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-4 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"><RefreshCw className="size-4" aria-hidden="true" /> إعادة تحميل ملخص الوردية</button>
            </div>
          ) : paymentMethods.length === 0 ? (
            <div className="p-4 bg-surface-muted border border-border rounded-xl text-foreground text-sm">
              لا توجد حركات مالية في هذه الوردية. يمكنك تقفيلها مباشرة.
            </div>
          ) : (
            <div className="space-y-4">
              <p className="rounded-lg bg-info-soft p-3 text-sm text-foreground">خانات العد مملوءة بالمبالغ المتوقعة مبدئيًا. راجع العد الفعلي لكل طريقة دفع وعدّل القيم قبل القفل.</p>
              {paymentMethods.map((pm) => {
                const variance = variances[pm.paymentMethodKey] || 0;
                return (
                  <div
                    key={pm.paymentMethodKey}
                    className="bg-surface-muted border border-border rounded-xl p-4"
                  >
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="break-words text-base font-bold text-foreground">{pm.paymentMethodName ?? 'طريقة دفع غير محددة'}</h3>
                      {getVarianceBadge(variance, pm.net)}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
                      <div>
                        <label className="block text-xs text-muted-foreground font-medium mb-2">
                          المبلغ المتوقع (النظام)
                        </label>
                        <div className="bg-surface-muted border border-border rounded-lg px-3 py-2">
                          <span className="text-sm font-bold text-foreground">{formatCurrency(pm.net)}</span>
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs text-muted-foreground font-medium mb-2">
                          العد الفعلي
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          inputMode="decimal"
                          aria-label={`العد الفعلي - ${pm.paymentMethodName ?? pm.paymentMethodKey}`}
                          value={countedAmounts[pm.paymentMethodKey] || ''}
                          onChange={(e) =>
                            setCountedAmounts((prev) => ({
                              ...prev,
                              [pm.paymentMethodKey]: e.target.value,
                            }))
                          }
                          disabled={busy}
                          className="min-h-11 w-full bg-surface-muted border border-border rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-warning/50 transition-colors disabled:opacity-50"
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
                        aria-label={`ملاحظات - ${pm.paymentMethodName ?? pm.paymentMethodKey}`}
                        placeholder="أضف ملاحظة إذا كان هناك فرق..."
                        value={notes[pm.paymentMethodKey] || ''}
                        onChange={(e) =>
                          setNotes((prev) => ({
                            ...prev,
                            [pm.paymentMethodKey]: e.target.value,
                          }))
                        }
                        disabled={busy}
                        className="min-h-11 w-full bg-surface-muted border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-warning/50 transition-colors disabled:opacity-50"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {loadedMethods !== null && paymentMethods.length > 0 && (
            <div className="mt-6 bg-surface-muted border border-border rounded-xl p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <span className="text-xs text-muted-foreground block mb-1">إجمالي النظام</span>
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
            يمكنك تقفيل الوردية حتى لو كان هناك فرق — الملاحظة اختيارية.
          </p>
        </div>

        <div className="grid shrink-0 grid-cols-2 gap-2 border-t border-border bg-popover p-3 sm:p-5">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="min-h-11 px-4 py-2 bg-surface-muted text-muted-foreground border border-border rounded-xl text-sm font-medium hover:bg-surface-muted transition-colors disabled:opacity-50"
          >
            إلغاء
          </button>
          <button
            type="button"
            onClick={() => void submitClose()}
            disabled={!canSubmit}
            aria-busy={saving || undefined}
            className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                جاري التقفيل...
              </>
            ) : (
              <>
                <Lock className="h-4 w-4" />
                {paymentMethods.some(pm => (variances[pm.paymentMethodKey] || 0) !== 0) ? 'قفل الوردية مع الفرق' : 'قفل الوردية'}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
