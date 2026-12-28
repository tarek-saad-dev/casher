'use client';

import { useState, useEffect } from 'react';
import { Lock, Save, X, AlertTriangle, CheckCircle } from 'lucide-react';
import { TREASURY_BRANCH_MISMATCH } from '@/lib/treasury/expectedBranch';
import TreasuryDailyIncomeSources from '@/components/treasury/TreasuryDailyIncomeSources';
import type { CloseReconciliationMethod } from '@/lib/treasury/verifyCloseReconciliation';
import type { DailyTreasuryData, PaymentMethodBreakdown, ReconciliationInput, VarianceStatus } from '@/lib/types/treasury';

const EMPTY_CLOSE_METHODS: CloseReconciliationMethod[] = [];
interface TreasuryClosePanelProps {
  paymentMethods: PaymentMethodBreakdown[];
  incomeSources: DailyTreasuryData['incomeSources'];
  totalInflow: number;
  newDay: string;
  shiftMoveId?: number;
  expectedBranchId?: number;
  onBranchMismatch?: () => void;
  onClose: () => void;
  onSaved: () => void;
}

export default function TreasuryClosePanel({ 
  paymentMethods: _reportedMethods, 
  incomeSources,
  totalInflow,
  newDay,
  shiftMoveId,
  expectedBranchId,
  onBranchMismatch,
  onClose,
  onSaved
}: TreasuryClosePanelProps) {
  const [physicalMethods, setPhysicalMethods] = useState<CloseReconciliationMethod[]>([]);
  const [previewScope, setPreviewScope] = useState<string|null>(null);
  const scope = `${expectedBranchId??''}:${newDay}`;
  const paymentMethods = previewScope===scope ? physicalMethods : EMPTY_CLOSE_METHODS;
  const [countedAmounts, setCountedAmounts] = useState<{ [key: string]: string }>({});
  const [notes, setNotes] = useState<{ [key: string]: string }>({});
  const [reason, setReason] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [variances, setVariances] = useState<{ [key: string]: number }>({});

  useEffect(() => {
    let cancelled=false;
    setPreviewScope(null);
    setError(null);
    (async()=>{
      try{
        const endpoint='/api/treasury/reconciliation-preview?newDay='+encodeURIComponent(newDay)+(expectedBranchId==null?'':'&expectedBranchId='+expectedBranchId);
        const response=await fetch(endpoint,{cache:'no-store'});
        const result=await response.json();
        if(cancelled)return;
        if(!response.ok){
          if(response.status===409&&result.code===TREASURY_BRANCH_MISMATCH)onBranchMismatch?.();
          throw new Error(result.error||'فشل تحميل الحركات الفعلية');
        }
        if(result.basis!=='physical_signed_movements'||result.shiftMoveId!==null||(expectedBranchId!=null&&result.branchId!==expectedBranchId)||!Array.isArray(result.paymentMethods))throw new Error('تعذر إثبات الحركات الفعلية للتقفيل');
        setPhysicalMethods(result.paymentMethods);
        setPreviewScope(scope);
      }catch(err){if(!cancelled)setError(err instanceof Error?err.message:'فشل تحميل الحركات الفعلية');}
    })();
    return()=>{cancelled=true;};
  }, [newDay,expectedBranchId,onBranchMismatch,scope]);

  useEffect(() => {
    // Initialize with authoritative signed physical amounts
    const initial: { [key: string]: string } = {};
    paymentMethods.forEach(pm => {
      initial[pm.paymentMethodKey] = pm.net.toFixed(2);
    });
    setCountedAmounts(initial);
  }, [paymentMethods]);

  useEffect(() => {
    // Calculate variances
    const newVariances: { [key: string]: number } = {};
    paymentMethods.forEach(pm => {
      const counted = parseFloat(countedAmounts[pm.paymentMethodKey] || '0');
      newVariances[pm.paymentMethodKey] = counted - pm.net;
    });
    setVariances(newVariances);
  }, [countedAmounts, paymentMethods]);

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('ar-EG-u-nu-latn', {
      style: 'decimal',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount) + ' ج.م';
  };

  const getVarianceStatus = (variance: number, systemAmount: number): VarianceStatus => {
    const absVariance = Math.abs(variance);
    const percentage = systemAmount !== 0 ? (absVariance / Math.abs(systemAmount)) * 100 : 0;
    
    if (absVariance <= 50) return 'acceptable';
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
    if(previewScope!==scope)return;
    if (!reason.trim()) {
      setError('يجب إدخال سبب لتقفيل اليوم');
      return;
    }
    setSaving(true);
    setError(null);

    try {
      const reconciliations: ReconciliationInput[] = paymentMethods.map(pm => ({
        paymentMethodId: pm.paymentMethodId,
        systemAmount: pm.net,
        countedAmount: parseFloat(countedAmounts[pm.paymentMethodKey] || '0'),
        notes: notes[pm.paymentMethodKey] || undefined
      }));

      const endpoint = '/api/treasury/reconciliation' + (expectedBranchId == null ? '' : `?expectedBranchId=${expectedBranchId}`);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newDay,
          shiftMoveId,
          reason: reason.trim(),
          reconciliations
        })
      });

      const result = await response.json();

      if (response.status === 409 && result.code === TREASURY_BRANCH_MISMATCH) onBranchMismatch?.();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'فشل حفظ القفل');
      }

      onSaved();
      onClose();
      
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      setSaving(false);
    }
  };

  const totalSystemAmount = paymentMethods.reduce((sum, pm) => sum + pm.net, 0);
  const totalCountedAmount = paymentMethods.reduce((sum, pm) =>
    sum + parseFloat(countedAmounts[pm.paymentMethodKey] || '0'), 0
  );
  const totalVariance = totalCountedAmount - totalSystemAmount;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-gradient-to-br from-card to-card border border-border rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-border">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-warning-soft rounded-xl">
              <Lock className="h-5 w-5 text-warning" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-foreground">قفل اليوم</h2>
              <p className="text-sm text-muted-foreground">أدخل صافي الحركات الفعلية المعدودة (الوارد ناقص الصادر). السالب يعني أن الصادر أكبر.</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-muted rounded-lg transition-colors"
          >
            <X className="h-5 w-5 text-muted-foreground" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto max-h-[calc(90vh-200px)]">
          {error && (
            <div className="mb-4 p-4 bg-destructive-soft border border-destructive/20 rounded-xl text-destructive text-sm">
              {error}
            </div>
          )}

          <div className="mb-4"><TreasuryDailyIncomeSources sources={incomeSources} total={totalInflow} /></div>

          <div className="space-y-4">
            {previewScope!==scope&&!error&&<p className="text-sm text-muted-foreground">جاري تحميل الحركات الفعلية للتقفيل…</p>}
            {paymentMethods.map((pm) => {
              const variance = variances[pm.paymentMethodKey] || 0;

              return (
                <div
                  key={pm.paymentMethodKey}
                  className="bg-muted border border-border rounded-xl p-4"
                >
                  {/* Payment Method Header */}
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-bold text-foreground">{pm.paymentMethodName}</h3>
                    {getVarianceBadge(variance, pm.net)}
                  </div>

                  {/* Amounts Grid */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4 mb-4">
                    {/* System Amount */}
                    <div>
                      <label className="block text-xs text-muted-foreground font-medium mb-2">
                        صافي الحركة الفعلية (النظام)
                      </label>
                      <div className="bg-muted border border-border rounded-lg px-3 py-2">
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
                        type="number" inputMode="decimal"
                        step="0.01"
                        value={countedAmounts[pm.paymentMethodKey] || ''}
                        onChange={(e) => handleCountedAmountChange(pm.paymentMethodKey, e.target.value)}
                        className="w-full bg-muted border border-border rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:border-warning/50 transition-colors"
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
                          {variance >= 0 ? '+' : ''}{formatCurrency(variance)}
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
                      value={notes[pm.paymentMethodKey] || ''}
                      onChange={(e) => handleNotesChange(pm.paymentMethodKey, e.target.value)}
                      className="w-full bg-muted border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder-muted-foreground focus:outline-none focus:border-warning/50 transition-colors"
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
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="أدخل سبب تقفيل اليوم..."
              rows={2}
              disabled={saving}
              className="w-full bg-muted border border-border rounded-xl px-4 py-3 text-foreground placeholder-muted-foreground focus:outline-none focus:border-warning/50 focus:ring-1 focus:ring-warning/50 transition-colors resize-none"
            />
          </div>

          {/* Total Summary */}
          <div className="mt-6 bg-muted border border-border rounded-xl p-4">
            <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-3 sm:gap-4">
              <div>
                <span className="text-xs text-muted-foreground block mb-1">إجمالي صافي الحركة الفعلية</span>
                <span className="text-lg font-bold text-foreground">{formatCurrency(totalSystemAmount)}</span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block mb-1">إجمالي العد</span>
                <span className="text-lg font-bold text-foreground">{formatCurrency(totalCountedAmount)}</span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block mb-1">الفرق الكلي</span>
                <span className={`text-lg font-bold ${
                  Math.abs(totalVariance) <= 50 ? 'text-success' : 'text-destructive'
                }`}>
                  {totalVariance >= 0 ? '+' : ''}{formatCurrency(totalVariance)}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 p-6 border-t border-border">
          <button
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 bg-muted text-muted-foreground border border-border rounded-xl text-sm font-medium hover:bg-accent transition-colors disabled:opacity-50"
          >
            إلغاء
          </button>
          <button
            onClick={handleSave}
            disabled={saving||previewScope!==scope}
            className="flex items-center gap-2 px-4 py-2 bg-warning-soft text-warning border border-warning/30 rounded-xl text-sm font-medium hover:bg-warning/10 transition-colors disabled:opacity-50"
          >
            {saving ? (
              <>
                <div className="h-4 w-4 border-2 border-warning/30 border-t-warning rounded-full animate-spin" />
                جاري الحفظ...
              </>
            ) : (
              <>
                <Save className="h-4 w-4" />
                حفظ القفل
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
