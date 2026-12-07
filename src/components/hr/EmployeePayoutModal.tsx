'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Loader2, Wallet, RefreshCw } from 'lucide-react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { getCairoMonthCloseAwareDate } from '@/lib/businessDate';

const fmt = (n: number) =>
  new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

interface PaymentMethodOption {
  PaymentID: number;
  PaymentMethod: string;
}

export interface EmployeePayoutTarget {
  empId: number;
  empName: string;
  payrollMonth: string;
  branchId: number;
  branchLabel: string;
  monthBalance: number;
}

interface EmployeePayoutModalProps {
  open: boolean;
  onClose: () => void;
  employee: EmployeePayoutTarget | null;
  dualWriteEnabled: boolean;
  defaultPayoutDate?: string;
  onSuccess: (message: string) => void;
}

function todayDateStr(): string {
  return getCairoMonthCloseAwareDate();
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `settle-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function EmployeePayoutModal({
  open,
  onClose,
  employee,
  dualWriteEnabled,
  defaultPayoutDate,
  onSuccess,
}: EmployeePayoutModalProps) {
  const [payoutDate, setPayoutDate] = useState(defaultPayoutDate ?? todayDateStr());
  const [paymentMethodId, setPaymentMethodId] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const idempotencyKeyRef = useRef<string>('');
  const session = useMemo(() => ({
    open, empId: employee?.empId, branchId: employee?.branchId,
    payrollMonth: employee?.payrollMonth, balance: employee?.monthBalance, defaultPayoutDate,
  }), [open, employee?.empId, employee?.branchId, employee?.payrollMonth, employee?.monthBalance, defaultPayoutDate]);
  const scope = useMemo(() => ({ session, attempt }), [session, attempt]);
  const [methodsResult, setMethodsResult] = useState<{ scope: typeof scope; items: PaymentMethodOption[] | null; error: string | null } | null>(null);
  const currentMethods = methodsResult?.scope === scope ? methodsResult : null;
  const paymentMethods = currentMethods?.items ?? [];
  const loadingMethods = open && !currentMethods;
  const [submittedPayload, setSubmittedPayload] = useState<string | null>(null);

  useEffect(() => {
    if (!session.open) return;
    setNotes('');
    setError('');
    setPayoutDate(session.defaultPayoutDate ?? todayDateStr());
    setPaymentMethodId('');
    setSubmittedPayload(null);
    idempotencyKeyRef.current = createIdempotencyKey();
  }, [session]);

  useEffect(() => {
    if (!scope.session.open || !scope.session.empId) return;
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch('/api/incomes/meta', { signal: controller.signal, cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'فشل تحميل طرق الدفع');
        if (!Array.isArray(data.paymentMethods) || !data.paymentMethods.every((pm: PaymentMethodOption) =>
          pm && Number.isInteger(pm.PaymentID) && pm.PaymentID > 0 && typeof pm.PaymentMethod === 'string')) {
          throw new Error('تعذر التحقق من طرق الدفع المتاحة');
        }
        if (!controller.signal.aborted) setMethodsResult({ scope, items: data.paymentMethods, error: null });
      } catch (e) {
        if (!controller.signal.aborted) setMethodsResult({ scope, items: null, error: e instanceof Error ? e.message : 'فشل تحميل طرق الدفع' });
      }
    }
    void load();
    return () => controller.abort();
  }, [scope]);

  const settlementAmount = employee?.monthBalance ?? 0;
  const hasPositiveBalance = Number.isFinite(settlementAmount) && settlementAmount > 0;
  const fieldsLocked = submitting || submittedPayload !== null;
  const canSubmit = dualWriteEnabled
    && !!employee
    && hasPositiveBalance
    && paymentMethods.some(pm => String(pm.PaymentID) === paymentMethodId)
    && /^\d{4}-\d{2}-\d{2}$/.test(payoutDate)
    && !currentMethods?.error
    && !submitting
    && !loadingMethods;

  const handleSubmit = async () => {
    if (!employee || !canSubmit || submitLock.current) return;

    submitLock.current = true;
    setSubmitting(true);
    setError('');

    try {
      const payload = submittedPayload ?? JSON.stringify({
          empId: employee.empId,
          amount: settlementAmount,
          expectedBalance: settlementAmount,
          payrollMonth: employee.payrollMonth,
          confirmedLedgerBranchId: employee.branchId,
          paymentMethodId: Number(paymentMethodId),
          payoutDate,
          idempotencyKey: idempotencyKeyRef.current,
          notes: notes.trim() || undefined,
        });
      setSubmittedPayload(payload);
      const res = await fetch('/api/admin/hr/employee-ledger/payout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'فشل صرف المستحقات');
      }

      if (data.success !== true ||
        (data.branchId !== undefined && data.branchId !== employee.branchId) ||
        (data.payrollMonth !== undefined && data.payrollMonth !== employee.payrollMonth) ||
        (data.settlementAmount !== undefined && data.settlementAmount !== settlementAmount)) {
        throw new Error('تعذر تأكيد نتيجة صرف المستحقات للموظف والفرع والشهر المحددين');
      }

      onSuccess(
        data.idempotentReplay
          ? 'تمت تسوية مستحقات الموظف مسبقاً — لا حركة مكررة'
          : 'تم صرف مستحقات الموظف كسلفة أخيرة للشهر وتسجيلها في الدفتر والخزنة',
      );
      onClose();
    } catch (e: unknown) {
      setError((e instanceof Error ? e.message : 'فشل صرف المستحقات') + ' — راجع الدفتر قبل بدء عملية جديدة. إعادة المحاولة ترسل نفس الطلب دون تعديل.');
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !submitLock.current) onClose(); }}>
      <DialogContent className="bg-surface border-border text-foreground sm:max-w-md" showCloseButton={!submitting} dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <Wallet className="w-5 h-5 text-primary" />
            صرف مستحقات — سلفة أخيرة للشهر
          </DialogTitle>
        </DialogHeader>

        {!dualWriteEnabled ? (
          <div className="p-3 rounded-lg border border-warning/30 bg-warning-soft text-warning text-sm">
            ميزة صرف المستحقات تتطلب تفعيل <code className="text-warning">EMP_LEDGER_DUAL_WRITE_ENABLED=true</code>
          </div>
        ) : null}

        {employee ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-surface-muted/40 p-3 space-y-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">الموظف</span>
                <span className="font-semibold">{employee.empName}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">شهر الرواتب</span>
                <span className="font-mono">{employee.payrollMonth}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">الفرع التشغيلي النشط</span>
                <span className="font-semibold">{employee.branchLabel}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60">
                <span className="text-muted-foreground">مبلغ التسوية (رصيد الشهر)</span>
                <span className={`font-mono font-bold ${hasPositiveBalance ? 'text-warning' : 'text-muted-foreground'}`}>
                  {Number.isFinite(settlementAmount) ? fmt(settlementAmount) + ' ج.م' : 'غير متاح'}
                </span>
              </div>
              {hasPositiveBalance && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/25 bg-success-soft p-2">
                <span className="text-muted-foreground">رصيد الشهر المتوقع بعد التسوية في هذا الفرع</span>
                <strong className="font-mono text-success">{fmt(0)} ج.م</strong>
              </div>}
            </div>

            <div className="rounded-lg border border-info/25 bg-info-soft p-3 text-xs text-info leading-relaxed">
              سيتم تسجيل المبلغ كسلفة أخيرة للشهر {employee.payrollMonth} — صرف مستحقات
              على الفرع التشغيلي النشط ({employee.branchLabel}) فقط،
              مع خصم واحد من الخزنة وقيد مدين واحد في دفتر الموظف (سبب: سلفة).
              لا يُنشأ قيد «صرف» منفصل. عرض كل الفروع أو فرع غير فرع الجلسة لا يفتح هذه التسوية.
            </div>

            {!hasPositiveBalance && (
              <div className="p-3 rounded-lg border border-warning/30 bg-warning-soft text-warning text-sm">
                لا يوجد مستحقات موجبة لهذا الموظف في هذا الشهر والفرع — لا يمكن تنفيذ صرف مستحقات.
              </div>
            )}

            {currentMethods?.error && <div role="alert" className="space-y-2 rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-sm text-destructive">
              <p>{currentMethods.error}</p>
              <Button type="button" variant="outline" className="min-h-11" disabled={fieldsLocked} onClick={() => { setPaymentMethodId(''); setAttempt(value => value + 1); }}><RefreshCw className="size-4" aria-hidden="true" /> إعادة تحميل طرق الدفع</Button>
            </div>}
            {currentMethods?.items?.length === 0 && <p role="status" className="text-sm text-muted-foreground">لا توجد طرق دفع متاحة.</p>}
            <div>
              <label className="block text-sm font-medium mb-2">طريقة الدفع</label>
              <Select
                value={paymentMethodId}
                onValueChange={setPaymentMethodId}
                disabled={!dualWriteEnabled || fieldsLocked || loadingMethods || !hasPositiveBalance || !paymentMethods.length}
              >
                <SelectTrigger aria-label="طريقة الدفع" className="min-h-11 bg-surface-muted border-border">
                  <SelectValue placeholder={loadingMethods ? 'جاري التحميل...' : 'اختر طريقة الدفع'} />
                </SelectTrigger>
                <SelectContent className="bg-surface border-border">
                  {paymentMethods.map((pm) => (
                    <SelectItem key={pm.PaymentID} value={String(pm.PaymentID)}>
                      {pm.PaymentMethod}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label htmlFor="payout-date" className="block text-sm font-medium mb-2">تاريخ الصرف</label>
              <Input
                id="payout-date"
                type="date"
                value={payoutDate}
                onChange={(e) => setPayoutDate(e.target.value)}
                className="min-h-11 bg-surface-muted border-border"
                disabled={!dualWriteEnabled || fieldsLocked || !hasPositiveBalance}
              />
            </div>

            <div>
              <label htmlFor="payout-notes" className="block text-sm font-medium mb-2">ملاحظات (اختياري)</label>
              <Input
                id="payout-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="ملاحظات إضافية"
                className="min-h-11 bg-surface-muted border-border"
                disabled={!dualWriteEnabled || fieldsLocked || !hasPositiveBalance}
              />
            </div>

            {error && (
              <div role="alert" className="p-3 rounded-lg border border-destructive/30 bg-destructive-soft text-destructive text-sm">
                {error}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 border-border"
                onClick={onClose}
                disabled={submitting}
              >
                إلغاء
              </Button>
              <Button
                type="button"
                className="min-h-11"
                aria-busy={submitting || undefined}
                onClick={() => void handleSubmit()}
                disabled={!canSubmit}
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin ml-2" />
                    جاري الصرف...
                  </>
                ) : (
                  submittedPayload ? 'إعادة نفس الطلب' : 'تأكيد صرف المستحقات'
                )}
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
