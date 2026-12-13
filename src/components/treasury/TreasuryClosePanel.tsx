'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Lock, Save, X, AlertTriangle, CheckCircle, Loader2, RefreshCw } from 'lucide-react';
import { useSession } from '@/hooks/useSession';
import type { DailyTreasuryData, PaymentMethodBreakdown, ReconciliationInput, VarianceStatus } from '@/lib/types/treasury';

interface TreasuryClosePanelProps {
  paymentMethods: PaymentMethodBreakdown[];
  newDay: string;
  shiftMoveId?: number;
  onClose: () => void;
  onSaved: () => void;
}

export default function TreasuryClosePanel({ 
  newDay,
  onClose,
  onSaved
}: TreasuryClosePanelProps) {
  const { user } = useSession();
  const [attempt, setAttempt] = useState(0);
  const scope = useMemo(() => ({ newDay, branchId: user?.ActiveBranchID, attempt }), [newDay, user?.ActiveBranchID, attempt]);
  const validDay = typeof newDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(newDay);
  const [result, setResult] = useState<{ scope: typeof scope; methods: PaymentMethodBreakdown[] | null; error: string | null } | null>(null);
  const currentResult = result?.scope === scope ? result : null;
  const loadedMethods = currentResult?.methods ?? null;
  const paymentMethods = loadedMethods ?? [];
  const loadingSummary = validDay && !currentResult;
  const summaryError = !validDay ? 'اختر يوم عمل محددًا قبل قفل اليوم.' : currentResult?.error;
  const [countedAmounts, setCountedAmounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!validDay) return;
    const controller = new AbortController();
    setError(null);
    const load = async () => {
      try {
        const res = await fetch(`/api/treasury/daily-summary?newDay=${encodeURIComponent(scope.newDay)}`, { signal: controller.signal, cache: 'no-store' });
        const data: DailyTreasuryData = await res.json();
        if (!res.ok) throw new Error((data as unknown as { error?: string }).error || 'فشل تحميل ملخص اليوم');
        if (!data?.filters?.dayDate || data.filters.newDay !== scope.newDay ||
          data.filters.shiftMoveId != null || data.filters.userId != null || data.filters.dateFrom != null || data.filters.dateTo != null ||
          !Array.isArray(data.paymentMethods) || !data.paymentMethods.every(pm => pm && typeof pm.paymentMethodKey === 'string' && typeof pm.net === 'number' && Number.isFinite(pm.net))) {
          throw new Error('تعذر التحقق من ملخص يوم العمل بالكامل');
        }
        if (controller.signal.aborted) return;
        const methods = data.paymentMethods;
        const initial: Record<string, string> = {};
        methods.forEach(pm => { initial[pm.paymentMethodKey] = pm.net.toFixed(2); });
        setCountedAmounts(initial);
        setNotes({});
        setReason('');
        setResult({ scope, methods, error: null });
      } catch (err) {
        if (!controller.signal.aborted) setResult({ scope, methods: null, error: err instanceof Error ? err.message : 'فشل تحميل ملخص اليوم' });
      }
    };
    void load();
    return () => controller.abort();
  }, [scope, validDay]);

  const variances = Object.fromEntries(paymentMethods.map(pm => [
    pm.paymentMethodKey, parseFloat(countedAmounts[pm.paymentMethodKey] || '0') - pm.net,
  ]));
  const countsValid = paymentMethods.every(pm => !!countedAmounts[pm.paymentMethodKey]?.trim() && Number.isFinite(Number(countedAmounts[pm.paymentMethodKey])));
  const canSubmit = !saving && loadedMethods !== null && paymentMethods.length > 0;

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('ar-EG', {
      style: 'decimal',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount) + ' ج.م';
  };

  const getVarianceStatus = (variance: number, systemAmount: number): VarianceStatus => {
    const absVariance = Math.abs(variance);
    const percentage = systemAmount !== 0 ? (absVariance / Math.abs(systemAmount)) * 100 : 0;
    
    if (absVariance <= 50) return 'acceptable';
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
    } else if (status === 'warning') {
      return (
        <div className="flex items-center gap-1.5 px-2 py-1 bg-warning-soft text-warning border border-warning/20 rounded-full text-xs font-medium">
          <AlertTriangle className="h-3 w-3" />
          فرق بسيط
        </div>
      );
    } else {
      return (
        <div className="flex items-center gap-1.5 px-2 py-1 bg-destructive-soft text-destructive border border-destructive/20 rounded-full text-xs font-medium">
          <AlertTriangle className="h-3 w-3" />
          فرق كبير
        </div>
      );
    }
  };

  const handleCountedAmountChange = (paymentMethodKey: string, value: string) => {
    setCountedAmounts(prev => ({
      ...prev,
      [paymentMethodKey]: value
    }));
  };

  const handleNotesChange = (paymentMethodKey: string, value: string) => {
    setNotes(prev => ({
      ...prev,
      [paymentMethodKey]: value
    }));
  };

  const handleSave = async () => {
    if (saveLock.current || !canSubmit) return;
    if (!countsValid) {
      setError('أدخل العد الفعلي لكل طريقة دفع، واكتب صفرًا إذا لم يوجد رصيد معدود.');
      return;
    }
    if (!reason.trim()) {
      setError('يجب إدخال سبب لتقفيل اليوم');
      return;
    }
    saveLock.current = true;
    setSaving(true);
    setError(null);

    try {
      const reconciliations: ReconciliationInput[] = paymentMethods.map(pm => ({
        paymentMethodId: pm.paymentMethodId,
        systemAmount: pm.net,
        countedAmount: parseFloat(countedAmounts[pm.paymentMethodKey] || '0'),
        notes: notes[pm.paymentMethodKey] || undefined
      }));

      const response = await fetch('/api/treasury/reconciliation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newDay,
          reason: reason.trim(),
          reconciliations
        })
      });

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.error || 'فشل حفظ القفل');
      }

      onSaved();
      onClose();
      
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };

  const totalSystemAmount = paymentMethods.reduce((sum, pm) => sum + pm.net, 0);
  const totalCountedAmount = paymentMethods.reduce((sum, pm) =>
    sum + parseFloat(countedAmounts[pm.paymentMethodKey] || '0'), 0
  );
  const totalVariance = totalCountedAmount - totalSystemAmount;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="day-recon-title" className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border p-3 sm:p-5">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-warning-soft rounded-xl">
              <Lock className="h-5 w-5 text-warning" />
            </div>
            <div>
              <h2 id="day-recon-title" className="text-lg font-bold text-foreground">قفل يوم العمل بالكامل</h2>
              <p className="text-sm text-muted-foreground">{validDay ? newDay : 'لم يتم اختيار يوم'}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="إغلاق نافذة قفل اليوم"
            className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <X className="h-5 w-5 text-muted-foreground" />
          </button>
        </div>

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-5">
          {error && (
            <div role="alert" className="mb-4 p-4 bg-destructive-soft border border-destructive/20 rounded-xl text-destructive text-sm">
              {error}
            </div>
          )}

          <p className="mb-3 rounded-lg bg-info-soft p-3 text-sm text-foreground">القفل يشمل كل حركات الفرع في يوم العمل المحدد، وليس الوردية أو المستخدم أو نطاق التاريخ المفلتر.</p>
          {loadingSummary ? (
            <p role="status" aria-busy="true" className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="size-5 animate-spin" aria-hidden="true" /> جاري تحميل ملخص اليوم بالكامل...</p>
          ) : summaryError ? (
            <div role="alert" className="space-y-3 rounded-lg border border-destructive/20 bg-destructive-soft p-3">
              <p className="text-sm text-destructive">{summaryError}</p>
              {validDay && <button type="button" onClick={() => setAttempt(value => value + 1)} className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-4 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"><RefreshCw className="size-4" aria-hidden="true" /> إعادة تحميل ملخص اليوم</button>}
            </div>
          ) : paymentMethods.length === 0 ? (
            <p role="status" className="rounded-lg border border-border bg-muted p-3 text-sm text-foreground">لا توجد طرق دفع للتسوية. قفل اليوم بهذه الشاشة يتطلب وجود تسوية واحدة على الأقل.</p>
          ) : (
          <>
          <p className="mb-3 text-sm text-muted-foreground">خانات العد مملوءة بالمبالغ المتوقعة مبدئيًا. راجع العد الفعلي وعدّل القيم قبل القفل.</p>
          <div className="space-y-4">
            {paymentMethods.map((pm) => {
              const variance = variances[pm.paymentMethodKey] || 0;

              return (
                <div
                  key={pm.paymentMethodKey}
                  className="bg-surface-muted border border-border rounded-xl p-4"
                >
                  {/* Payment Method Header */}
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="break-words text-base font-bold text-foreground">{pm.paymentMethodName ?? 'طريقة دفع غير محددة'}</h3>
                    {countedAmounts[pm.paymentMethodKey]?.trim() ? getVarianceBadge(variance, pm.net) : <span className="text-xs text-muted-foreground">العد غير مكتمل</span>}
                  </div>

                  {/* Amounts Grid */}
                  <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {/* System Amount */}
                    <div>
                      <label className="block text-xs text-muted-foreground font-medium mb-2">
                        المبلغ المتوقع (النظام)
                      </label>
                      <div className="bg-surface-muted border border-border rounded-lg px-3 py-2">
                        <span className="text-sm font-bold text-foreground">
                          {formatCurrency(pm.net)}
                        </span>
                      </div>
                    </div>

                    {/* Counted Amount */}
                    <div>
                      <label className="block text-xs text-muted-foreground font-medium mb-2">
                        العد الفعلي
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        inputMode="decimal"
                        aria-label={`العد الفعلي - ${pm.paymentMethodName ?? pm.paymentMethodKey}`}
                        disabled={saving}
                        value={countedAmounts[pm.paymentMethodKey] || ''}
                        onChange={(e) => handleCountedAmountChange(pm.paymentMethodKey, e.target.value)}
                        className="min-h-11 w-full bg-surface-muted border border-border rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-warning/50 transition-colors"
                      />
                    </div>

                    {/* Variance */}
                    <div>
                      <label className="block text-xs text-muted-foreground font-medium mb-2">
                        الفرق
                      </label>
                      <div className={`border rounded-lg px-3 py-2 ${
                        Math.abs(variance) <= 50
                          ? 'bg-success-soft border-success/10'
                          : 'bg-destructive-soft border-destructive/10'
                      }`}>
                        <span className={`text-sm font-bold ${
                          Math.abs(variance) <= 50 ? 'text-success' : 'text-destructive'
                        }`}>
                          {countedAmounts[pm.paymentMethodKey]?.trim() ? `${variance >= 0 ? '+' : ''}${formatCurrency(variance)}` : '—'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Notes */}
                  <div>
                    <label className="block text-xs text-muted-foreground font-medium mb-2">
                      ملاحظات (اختياري)
                    </label>
                    <input
                      type="text"
                      placeholder="أضف ملاحظة إذا كان هناك فرق..."
                      aria-label={`ملاحظات - ${pm.paymentMethodName ?? pm.paymentMethodKey}`}
                      disabled={saving}
                      value={notes[pm.paymentMethodKey] || ''}
                      onChange={(e) => handleNotesChange(pm.paymentMethodKey, e.target.value)}
                      className="min-h-11 w-full bg-surface-muted border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-warning/50 transition-colors"
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Reason */}
          <div className="mt-6">
            <label className="block text-sm font-medium text-muted-foreground mb-2">
              سبب تقفيل اليوم <span className="text-warning">*</span>
            </label>
            <textarea
              aria-label="سبب تقفيل اليوم"
              aria-required="true"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="أدخل سبب تقفيل اليوم..."
              rows={2}
              disabled={saving}
              className="w-full bg-surface-muted border border-border rounded-xl px-4 py-3 text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-warning/50 focus:ring-1 focus:ring-ring transition-colors resize-none"
            />
          </div>

          {/* Total Summary */}
          <div className="mt-6 bg-surface-muted border border-border rounded-xl p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <span className="text-xs text-muted-foreground block mb-1">إجمالي النظام</span>
                <span className="text-lg font-bold text-foreground">{formatCurrency(totalSystemAmount)}</span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block mb-1">إجمالي العد</span>
                <span className="text-lg font-bold text-foreground">{countsValid ? formatCurrency(totalCountedAmount) : '—'}</span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block mb-1">الفرق الكلي</span>
                <span className={`text-lg font-bold ${
                  Math.abs(totalVariance) <= 50 ? 'text-success' : 'text-destructive'
                }`}>
                  {countsValid ? `${totalVariance >= 0 ? '+' : ''}${formatCurrency(totalVariance)}` : '—'}
                </span>
              </div>
            </div>
          </div>
          </>
          )}
        </div>

        {/* Footer */}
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
            onClick={handleSave}
            disabled={!canSubmit}
            aria-busy={saving || undefined}
            className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            {saving ? (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                جاري الحفظ...
              </>
            ) : (
              <>
                <Save className="h-4 w-4" />
                {paymentMethods.some(pm => (variances[pm.paymentMethodKey] || 0) !== 0) ? 'قفل اليوم مع الفرق' : 'تأكيد قفل اليوم'}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
