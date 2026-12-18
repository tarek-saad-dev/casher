'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

type Destination = { BranchID: number; BranchName: string; ShiftID: number | null; UserName: string | null; BusinessDate: string | null; UnavailableReason: string | null };

export default function TransferInvoiceDialog({ invoiceId, onClose, onSuccess }: {
  invoiceId: number; onClose: () => void; onSuccess: () => void;
}) {
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [branch, setBranch] = useState('');
  const [shift, setShift] = useState('');
  const [sourceDay, setSourceDay] = useState<string | null>(null);
  const [sourceBlock, setSourceBlock] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const dialog = useRef<HTMLElement>(null);

  useEffect(() => { dialog.current?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/sales/${invoiceId}/transfer`, { signal: controller.signal })
      .then(async res => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'تعذر تحميل الفروع');
        setDestinations(data.destinations ?? []);
        setSourceDay(data.sourceDay ?? null);
        setSourceBlock(data.sourceBlock ?? null);
      })
      .catch(err => { if (!controller.signal.aborted) setError(err.message || 'تعذر تحميل الفروع'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [invoiceId]);

  const branches = [...new Map(destinations.map(d => [d.BranchID, d])).values()];
  const shifts = destinations.filter(d => String(d.BranchID) === branch && d.ShiftID != null && !d.UnavailableReason);
  const selectedDay = shifts.find(d => String(d.ShiftID) === shift)?.BusinessDate;

  const submit = async () => {
    if (pending.current || sourceBlock || !branch || !shift || !selectedDay || !reason.trim()) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const res = await fetch(`/api/sales/${invoiceId}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchId: Number(branch), shiftId: Number(shift), targetBusinessDate: selectedDay, reason: reason.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'تعذر نقل الفاتورة');
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر نقل الفاتورة');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  const fieldClass = 'w-full rounded-xl border border-border bg-surface-muted px-3 py-2.5 text-sm text-foreground';
  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-4" dir="rtl">
      <button type="button" aria-label="إلغاء النقل" className="absolute inset-0 bg-black/70" onClick={() => { if (!pending.current) onClose(); }} />
      <section ref={dialog} tabIndex={-1} data-invoice-transfer-dialog role="dialog" aria-modal="true" aria-label="نقل الفاتورة"
        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); if (!pending.current) onClose(); } }}
        className="relative max-h-[85dvh] overflow-y-auto w-full max-w-md space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-xl">
        <h3 className="flex items-center gap-2 text-lg font-bold"><ArrowLeftRight className="h-5 w-5 text-primary" /> نقل الفاتورة #{invoiceId}</h3>
        <p className="text-sm text-muted-foreground">انقل الفاتورة إلى فرع آخر مع الاحتفاظ برقمها وقيمتها وخدماتها.</p>
        {loading ? <p className="text-sm">جاري تحميل الفروع...</p> : (
          <>
            {sourceBlock && <p role="alert" className="text-sm text-destructive">{sourceBlock}</p>}
            {!branches.length && !error && <p className="text-sm text-muted-foreground">لا يوجد فرع آخر نشط داخل المنشأة.</p>}
            {branches.filter(d => d.UnavailableReason).map(d => <p key={d.BranchID} className="text-sm text-muted-foreground">{d.BranchName}: {d.UnavailableReason}</p>)}
            <label className="block space-y-1 text-sm">
              الفرع المستقبِل
              <select className={fieldClass} disabled={saving || Boolean(sourceBlock) || !branches.some(d => !d.UnavailableReason)} value={branch} onChange={e => {
                const value = e.target.value;
                setBranch(value);
                const available = destinations.filter(d => String(d.BranchID) === value && d.ShiftID != null && !d.UnavailableReason);
                setShift(available.length === 1 ? String(available[0].ShiftID) : '');
              }}>
                <option value="">اختر الفرع</option>
                {branches.map(d => <option key={d.BranchID} value={d.BranchID} disabled={Boolean(d.UnavailableReason)}>{d.BranchName}{d.UnavailableReason ? ` — ${d.UnavailableReason}` : ''}</option>)}
              </select>
            </label>
            {branch && shifts.length > 1 && <label className="block space-y-1 text-sm">
              الوردية المستقبِلة
              <select className={fieldClass} value={shift} disabled={saving} onChange={e => setShift(e.target.value)}>
                <option value="">اختر الوردية</option>
                {shifts.map(d => <option key={d.ShiftID ?? ""} value={d.ShiftID ?? ""}>{d.UserName ?? 'وردية'} #{d.ShiftID}</option>)}
              </select>
            </label>}
            {selectedDay && sourceDay && selectedDay !== sourceDay && <p className="text-sm text-muted-foreground">سيتم تسجيل الفاتورة في يوم عمل الفرع المستقبِل {selectedDay} بدلاً من {sourceDay}، وسيُحفظ التاريخ السابق في سجل النقل.</p>}
            <label className="block space-y-1 text-sm">
              سبب النقل
              <textarea className={fieldClass} rows={2} maxLength={500} value={reason} disabled={saving} onChange={e => setReason(e.target.value)} />
            </label>
          </>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex gap-2">
          <Button type="button" variant="outline" className="flex-1" disabled={saving} onClick={onClose}>إلغاء</Button>
          <Button type="button" className="flex-1" disabled={loading || saving || Boolean(sourceBlock) || !branch || !shift || !selectedDay || !reason.trim()} onClick={() => void submit()}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} تأكيد النقل
          </Button>
        </div>
      </section>
    </div>
  );
}
