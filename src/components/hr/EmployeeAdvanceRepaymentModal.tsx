'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Loader2, Banknote, RefreshCw } from 'lucide-react';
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

export interface EmployeeAdvanceRepaymentTarget {
  empId: number;
  empName: string;
  branchId: number;
  branchLabel: string;
  /** Negative branch balance (all-time / displayed debt magnitude). */
  outstandingDebt: number;
}

interface EmployeeAdvanceRepaymentModalProps {
  open: boolean;
  onClose: () => void;
  employee: EmployeeAdvanceRepaymentTarget | null;
  dualWriteEnabled: boolean;
  defaultDate?: string;
  onSuccess: (message: string) => void;
}

function todayDateStr(): string {
  return getCairoMonthCloseAwareDate();
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `repay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function EmployeeAdvanceRepaymentModal({
  open,
  onClose,
  employee,
  dualWriteEnabled,
  defaultDate,
  onSuccess,
}: EmployeeAdvanceRepaymentModalProps) {
  const [repayDate, setRepayDate] = useState(defaultDate ?? todayDateStr());
  const [amount, setAmount] = useState('');
  const [paymentMethodId, setPaymentMethodId] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const idempotencyKeyRef = useRef<string>('');
  const session = useMemo(() => ({
    open, empId: employee?.empId, branchId: employee?.branchId, defaultDate,
  }), [open, employee?.empId, employee?.branchId, defaultDate]);
  const scope = useMemo(() => ({ session, attempt }), [session, attempt]);
  const [methodsResult, setMethodsResult] = useState<{ scope: typeof scope; items: PaymentMethodOption[] | null; error: string | null } | null>(null);
  const [debtResult, setDebtResult] = useState<{ scope: typeof scope; debt: number | null; error: string | null } | null>(null);
  const currentMethods = methodsResult?.scope === scope ? methodsResult : null;
  const currentDebt = debtResult?.scope === scope ? debtResult : null;
  const paymentMethods = currentMethods?.items ?? [];
  const liveDebt = currentDebt?.debt ?? null;
  const debt = liveDebt ?? 0;
  const loadingMethods = open && !currentMethods;
  const loadingDebt = open && !currentDebt;
  const readError = currentDebt?.error || currentMethods?.error;
  const [submittedPayload, setSubmittedPayload] = useState<string | null>(null);

  useEffect(() => {
    if (!session.open) return;
    setNotes('');
    setError('');
    setRepayDate(session.defaultDate ?? todayDateStr());
    setPaymentMethodId('');
    setAmount('');
    setSubmittedPayload(null);
    idempotencyKeyRef.current = createIdempotencyKey();
  }, [session]);

  useEffect(() => {
    if (!scope.session.open || !scope.session.empId || !scope.session.branchId) return;
    const controller = new AbortController();
    const empId = scope.session.empId;
    const expectedBranchId = scope.session.branchId;
    async function loadMethods() {
      try {
        const res = await fetch('/api/incomes/meta', { signal: controller.signal, cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'فشل تحميل طرق الدفع');
        if (!Array.isArray(data.paymentMethods) || !data.paymentMethods.every((pm: PaymentMethodOption) =>
          pm && Number.isInteger(pm.PaymentID) && pm.PaymentID > 0 && typeof pm.PaymentMethod === 'string')) {
          throw new Error('طرق الدفع غير متاحة');
        }
        if (!controller.signal.aborted) setMethodsResult({ scope, items: data.paymentMethods, error: null });
      } catch (e) {
        if (!controller.signal.aborted) setMethodsResult({ scope, items: null, error: e instanceof Error ? e.message : 'فشل تحميل طرق الدفع' });
      }
    }
    async function loadDebt() {
      try {
        const res = await fetch(
          `/api/admin/hr/employee-ledger/advance-repayment?empId=${empId}&branchId=${expectedBranchId}`,
          { signal: controller.signal, cache: 'no-store' },
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'فشل تحميل المديونية');
        if (data.empId !== empId || data.branchId !== expectedBranchId ||
          typeof data.outstandingDebt !== 'number' || !Number.isFinite(data.outstandingDebt) || data.outstandingDebt < 0) {
          throw new Error('تعذر التحقق من مديونية الموظف والفرع المحددين');
        }
        if (controller.signal.aborted) return;
        setDebtResult({ scope, debt: data.outstandingDebt, error: null });
        setAmount(data.outstandingDebt > 0 ? String(data.outstandingDebt) : '');
      } catch (e) {
        if (!controller.signal.aborted) setDebtResult({ scope, debt: null, error: e instanceof Error ? e.message : 'فشل تحميل المديونية' });
      }
    }
    void loadMethods();
    void loadDebt();
    return () => controller.abort();
  }, [scope]);

  const parsedAmount = Number(amount);
  const amountOk =
    Number.isFinite(parsedAmount) && parsedAmount > 0 && parsedAmount <= debt + 1e-9;
  const canSubmit =
    dualWriteEnabled &&
    !!employee &&
    debt > 0 &&
    amountOk &&
    liveDebt !== null &&
    paymentMethods.some(pm => String(pm.PaymentID) === paymentMethodId) &&
    !!repayDate &&
    !submitting && !loadingMethods && !loadingDebt && !readError;

  const handleSubmit = async () => {
    if (!employee || !canSubmit || submitLock.current) return;
    submitLock.current = true;
    setSubmitting(true);
    setError('');
    try {
      const payload = submittedPayload ?? JSON.stringify({
          empId: employee.empId,
          branchId: employee.branchId,
          amount: parsedAmount,
          paymentMethodId: Number(paymentMethodId),
          date: repayDate,
          notes: notes.trim() || undefined,
          idempotencyKey: idempotencyKeyRef.current,
        });
      setSubmittedPayload(payload);
      const res = await fetch('/api/admin/hr/employee-ledger/advance-repayment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل تسجيل رد السلفة');
      if (data.success !== true || typeof data.employeeName !== 'string' || !Number.isFinite(data.amount) || !Number.isFinite(data.outstandingDebtAfter)) {
        throw new Error('تعذر تأكيد نتيجة الاستلام');
      }
      onSuccess(
        data.idempotentReplay
          ? `تم تأكيد رد سلفة سابق لـ ${data.employeeName}: ${fmt(data.amount)} ج.م`
          : `تم استلام رد سلفة من ${data.employeeName}: ${fmt(data.amount)} ج.م — المديونية المتبقية ${fmt(data.outstandingDebtAfter)} ج.م`,
      );
      onClose();
    } catch (e: unknown) {
      setError((e instanceof Error ? e.message : 'فشل تسجيل رد السلفة') + ' — راجع الدفتر قبل بدء عملية جديدة. إعادة المحاولة ترسل نفس الطلب.');
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  const fieldsLocked = submitting || submittedPayload !== null;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && !submitLock.current) onClose(); }}>
      <DialogContent className="sm:max-w-md bg-popover border-border text-popover-foreground" showCloseButton={!submitting} dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Banknote className="w-5 h-5 text-success" />
            رد سلفة
          </DialogTitle>
        </DialogHeader>

        {!employee ? (
          <p className="text-sm text-muted-foreground">لم يُحدد موظف</p>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg border border-border bg-surface-muted p-3 text-sm space-y-1">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-muted-foreground">الموظف</span>
                <span className="font-medium">{employee.empName}</span>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-muted-foreground">الفرع</span>
                <span>{employee.branchLabel}</span>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-muted-foreground">المديونية (شاملة المرحّل)</span>
                <span className="font-mono font-bold text-destructive">
                  {loadingDebt ? 'جاري التحميل…' : liveDebt === null ? 'غير متاحة' : `${fmt(debt)} ج.م`}
                </span>
              </div>
            </div>

            {readError && <div role="alert" className="space-y-2 rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-sm text-destructive">
              {currentDebt?.error && <p>{currentDebt.error}</p>}
              {currentMethods?.error && <p>{currentMethods.error}</p>}
              <Button type="button" variant="outline" disabled={fieldsLocked} className="min-h-11" onClick={() => { setPaymentMethodId(''); setAttempt(value => value + 1); }}><RefreshCw className="size-4" aria-hidden="true" /> إعادة تحميل البيانات</Button>
            </div>}
            {liveDebt === 0 && !loadingDebt && <p role="status" className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">لا توجد مديونية قابلة للسداد في هذا الفرع.</p>}
            {currentMethods?.items?.length === 0 && <p role="status" className="text-sm text-muted-foreground">لا توجد طرق دفع متاحة.</p>}
            <div className="space-y-2">
              <label htmlFor="repay-amount" className="text-xs text-muted-foreground">المبلغ المستلم</label>
              <div className="flex gap-2">
                <Input
                  id="repay-amount"
                  type="number"
                  inputMode="decimal"
                  disabled={fieldsLocked || liveDebt === null || debt <= 0}
                  min={0}
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="min-h-11 bg-card border-border"
                  dir="ltr"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0 border-border text-xs"
                  onClick={() => setAmount(String(debt))}
                  disabled={fieldsLocked || liveDebt === null || debt <= 0}
                >
                  كامل
                </Button>
              </div>
              {liveDebt !== null && amountOk && <p className="text-sm text-muted-foreground">المديونية المتوقعة بعد الاستلام: <strong className="text-foreground">{fmt(Math.max(0, debt - parsedAmount))} ج.م</strong></p>}
              {liveDebt !== null && parsedAmount > debt && <p className="text-xs text-destructive">المبلغ أكبر من المديونية المتاحة للسداد.</p>}
            </div>

            <div className="space-y-2">
              <label htmlFor="repay-date" className="text-xs text-muted-foreground">تاريخ الاستلام</label>
              <Input
                id="repay-date"
                type="date"
                disabled={fieldsLocked}
                value={repayDate}
                onChange={(e) => setRepayDate(e.target.value)}
                className="min-h-11 bg-card border-border"
                dir="ltr"
              />
            </div>

            <div className="space-y-2">
              <label className="text-xs text-muted-foreground">طريقة الدفع</label>
              <Select value={paymentMethodId} onValueChange={setPaymentMethodId} disabled={fieldsLocked || loadingMethods || !currentMethods?.items?.length}>
                <SelectTrigger aria-label="طريقة الدفع" className="min-h-11 bg-card border-border">
                  <SelectValue placeholder={loadingMethods ? 'جاري التحميل…' : 'اختر'} />
                </SelectTrigger>
                <SelectContent>
                  {paymentMethods.map((pm) => (
                    <SelectItem key={pm.PaymentID} value={String(pm.PaymentID)}>
                      {pm.PaymentMethod}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label htmlFor="repay-notes" className="text-xs text-muted-foreground">ملاحظات (اختياري)</label>
              <Input
                id="repay-notes"
                disabled={fieldsLocked}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="min-h-11 bg-card border-border"
                placeholder="مثال: سداد جزئي"
              />
            </div>

            <p className="text-[11px] text-muted-foreground leading-relaxed">
              تأكيد الاستلام يُسجِّل Cash IN + قيد دائن «رد سلفة» في خزينة فرع {employee.branchLabel} فقط،
              دون حذف السلف الأصلية أو تسجيل إيراد مبيعات. المبلغ لا يتجاوز المديونية الفعلية من الخادم.
            </p>

            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

            <div className="grid grid-cols-2 gap-2 pt-1">
              <Button type="button" variant="outline" className="min-h-11" onClick={onClose} disabled={submitting}>
                إلغاء
              </Button>
              <Button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={!canSubmit}
                aria-busy={submitting || undefined}
                className="min-h-11 gap-2"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {submittedPayload ? "إعادة نفس الطلب" : "تأكيد الاستلام"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
