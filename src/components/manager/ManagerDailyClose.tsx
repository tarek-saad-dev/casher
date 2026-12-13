'use client';

import { useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Lock, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

type Feedback = { date: string; message: string };

function isValidWorkDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export default function ManagerDailyClose({ workDate, blocked, onClosed, onBusyChange, onAttemptFinished }: {
  workDate: string;
  blocked: boolean;
  onClosed: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onAttemptFinished?: () => void;
}) {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState<'closing' | 'refreshing' | null>(null);
  const [reviewDate, setReviewDate] = useState<string | null>(null);
  const [completedDate, setCompletedDate] = useState<string | null>(null);
  const [closeError, setCloseError] = useState<Feedback | null>(null);
  const [refreshWarning, setRefreshWarning] = useState<Feedback | null>(null);
  const done = completedDate === workDate;
  const reviewing = reviewDate === workDate && !done;
  const error = closeError?.date === workDate ? closeError.message : null;
  const warning = refreshWarning?.date === workDate ? refreshWarning.message : null;
  const validDate = isValidWorkDate(workDate);

  async function refreshAttendance(date: string) {
    setRefreshWarning(null);
    try {
      await onClosed();
    } catch {
      setRefreshWarning({ date, message: 'تم تأكيد القفل، لكن تعذر تحديث شاشة الحضور. أعد تحديث الحضور فقط.' });
    }
  }

  async function closeDay() {
    if (blocked || done || inFlight.current || !reviewing || !validDate) return;
    inFlight.current = true;
    setReviewDate(null);
    setBusy('closing');
    onBusyChange?.(true);
    setCloseError(null);
    setRefreshWarning(null);
    try {
      const response = await fetch('/api/admin/hr/nightly-close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDate, dryRun: false, skipWhatsApp: true }),
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true) {
        throw new Error(result?.error || result?.errors?.[0] || 'لم يكتمل قفل اليوم. راجع الحالة قبل إعادة المحاولة.');
      }
      if (result.workDate !== workDate || result.dryRun !== false) {
        throw new Error('تعذر تأكيد نتيجة قفل يوم العمل المحدد. راجع سجل القفل قبل إعادة المحاولة.');
      }
      setCompletedDate(workDate);
      setBusy('refreshing');
      await refreshAttendance(workDate);
    } catch (cause) {
      setCloseError({ date: workDate, message: cause instanceof Error ? cause.message : 'تعذر الاتصال بالخادم؛ راجع حالة اليوم قبل إعادة المحاولة.' });
    } finally {
      inFlight.current = false;
      setBusy(null);
      onBusyChange?.(false);
      onAttemptFinished?.();
    }
  }

  async function retryRefresh() {
    if (!done || !warning || inFlight.current) return;
    inFlight.current = true;
    setBusy('refreshing');
    onBusyChange?.(true);
    try {
      await refreshAttendance(workDate);
    } finally {
      inFlight.current = false;
      setBusy(null);
      onBusyChange?.(false);
    }
  }

  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4 sm:p-5" aria-label="قفل اليوم">
      <div className="flex items-start gap-3">
        <Lock className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-foreground">قفل اليوم التلقائي · {workDate}</h2>
          <p className="mt-1 text-sm text-muted-foreground">بعد مراجعة وحفظ الحضور، شغّل قفل اليوم لكل الفروع النشطة في المنشأة، بدون رسائل واتساب.</p>
        </div>
      </div>
      {!validDate && <p role="alert" className="rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-sm text-destructive">اختر تاريخ يوم عمل صالح قبل القفل.</p>}
      {blocked && !done && <p className="rounded-lg bg-warning-soft p-3 text-sm text-foreground">انتظر تحميل الحضور واحفظ التعديلات وعالج أي خطأ قبل القفل.</p>}
      {error && <p role="alert" className="rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-sm text-destructive">{error}</p>}
      {done && <p role="status" className="flex items-start gap-2 rounded-lg bg-success-soft p-3 text-sm font-semibold text-success"><CheckCircle2 className="size-5 shrink-0" aria-hidden="true" />تم تنفيذ قفل اليوم {workDate} بنجاح</p>}
      {warning && <div role="alert" className="space-y-2 rounded-lg border border-warning/25 bg-warning-soft p-3">
        <p className="flex items-start gap-2 text-sm text-foreground"><AlertCircle className="size-5 shrink-0 text-warning" aria-hidden="true" />{warning}</p>
        <Button type="button" variant="outline" className="min-h-11" loading={busy === 'refreshing'} disabled={!!busy} onClick={() => void retryRefresh()}><RefreshCw className="size-4" aria-hidden="true" /> إعادة تحديث الحضور فقط</Button>
      </div>}
      {reviewing && <div id="manager-close-review-details" className="space-y-2 rounded-xl border border-warning/30 bg-warning-soft p-3">
        <h3 className="font-semibold text-foreground">راجع قبل تأكيد القفل</h3>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted-foreground">يوم العمل</dt><dd className="font-semibold">{workDate}</dd></div>
          <div><dt className="text-xs text-muted-foreground">النطاق</dt><dd className="font-semibold">كل الفروع النشطة في المنشأة</dd></div>
          <div><dt className="text-xs text-muted-foreground">الحضور والرواتب</dt><dd>استكمال الحضور الناقص بالقيم الافتراضية وحساب اليوميات والتارجت</dd></div>
          <div><dt className="text-xs text-muted-foreground">واتساب</dt><dd>لن تُرسل رسائل واتساب</dd></div>
        </dl>
      </div>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={reviewing ? 'outline' : 'default'} aria-expanded={reviewing} aria-controls={reviewing ? 'manager-close-review-details' : undefined} disabled={!!busy || done || (!reviewing && (blocked || !validDate))} onClick={() => setReviewDate(reviewing ? null : workDate)} className="min-h-11">
          {busy ? (busy === 'closing' ? 'جاري قفل اليوم...' : 'جاري تحديث الحضور...') : done ? 'تم القفل' : reviewing ? 'إلغاء المراجعة' : 'مراجعة وقفل اليوم'}
        </Button>
        {reviewing && <Button type="button" disabled={blocked || !!busy || !validDate} onClick={() => void closeDay()} className="min-h-11">تأكيد قفل يوم العمل</Button>}
      </div>
      {busy && <div role="status" aria-live="polite" className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-6 text-center text-white">
        {busy === 'closing' ? `جاري قفل يوم ${workDate}… برجاء عدم مغادرة الصفحة.` : 'جاري تحديث شاشة الحضور بعد تأكيد القفل…'}
      </div>}
    </section>
  );
}
