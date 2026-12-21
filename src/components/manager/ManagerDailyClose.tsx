'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';

export default function ManagerDailyClose({ workDate, blocked, onClosed, onBusyChange, onAttemptFinished }: {
  workDate: string;
  blocked: boolean;
  onClosed: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onAttemptFinished?: () => void;
}) {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);

  function requestCloseDay() {
    if (blocked || done || inFlight.current) return;
    setConfirmOpen(true);
  }

  async function closeDay() {
    if (blocked || done || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError('');
    try {
      const response = await fetch('/api/admin/hr/nightly-close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workDate, dryRun: false, skipWhatsApp: true }),
      });
      const result = await response.json();
      if (!response.ok || result.ok !== true) {
        throw new Error(result.error || result.errors?.[0] || 'لم يكتمل قفل اليوم. راجع الحالة قبل إعادة المحاولة.');
      }
      setDone(true);
      await onClosed();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذر الاتصال بالخادم؛ راجع حالة اليوم قبل إعادة المحاولة.');
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusyChange?.(false);
      onAttemptFinished?.();
    }
  }

  return (
    <section className="rounded-2xl border border-warning/30 bg-warning-soft p-5 space-y-3" aria-label="قفل اليوم">
      <h2 className="text-lg font-bold">قفل اليوم التلقائي · {workDate}</h2>
      <p className="text-sm text-muted-foreground">بعد مراجعة وحفظ الحضور، شغّل قفل اليوم لكل الفروع النشطة. نفس عملية القفل الحالية، بدون رسائل واتساب.</p>
      {blocked && <p className="text-sm text-warning">انتظر تحميل الحضور واحفظ التعديلات وعالج أي خطأ قبل القفل.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {done && <p role="status" className="text-success">تم تنفيذ قفل اليوم {workDate} بنجاح</p>}
      <Button disabled={blocked || busy || done} onClick={requestCloseDay} className="min-h-11">
        {busy ? 'جاري قفل اليوم...' : done ? 'تم القفل' : 'مراجعة وقفل اليوم'}
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        title={`قفل يوم العمل ${workDate}؟`}
        description="سيتم استكمال الحضور الناقص بالقيم الافتراضية وحساب اليوميات والتارجت لكل الفروع النشطة في المنشأة، وليس الفرع المعروض فقط. لن تُرسل رسائل واتساب."
        onConfirm={() => {
          setConfirmOpen(false);
          void closeDay();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
      {busy && <div role="dialog" aria-modal="true" aria-label="جاري قفل اليوم" className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-6 text-center text-white">
        جاري قفل يوم {workDate}… برجاء الانتظار وعدم مغادرة الصفحة.
      </div>}
    </section>
  );
}
