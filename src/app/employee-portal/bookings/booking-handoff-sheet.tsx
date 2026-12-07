'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MaskedPortalBooking } from '@/lib/employee-portal/bookingPrivacy';

type DetailService = {
  proId: number;
  name: string;
  qty: number;
  source: 'booked' | 'added';
  selected: boolean;
};

type CatalogService = {
  proId: number;
  name: string;
  durationMinutes: number | null;
};

type AddonPreview = {
  available: boolean;
  durationMinutes: number;
  expectedEndAt: string;
  proposedEndAt: string;
  reason?: string;
  alternatives: Array<{ empId: number; empName: string; startAt: string; endAt: string }>;
};


type Props = {
  booking: MaskedPortalBooking;
  open: boolean;
  onClose: () => void;
  onSent: () => void;
};

export default function BookingHandoffSheet(props: Props) {
  if (!props.open) return null;
  return <OpenBookingSheet key={props.booking.bookingId} {...props} />;
}

function OpenBookingSheet({ booking, onClose, onSent }: Props) {
  const [loading, setLoading] = useState(true);
  const [verified, setVerified] = useState(false);
  const [detailError, setDetailError] = useState('');
  const detailRequest = useRef<AbortController | null>(null);
  const actionLock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; detailRequest.current?.abort(); };
  }, []);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalog, setCatalog] = useState<CatalogService[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [addonCandidate, setAddonCandidate] = useState<CatalogService | null>(null);
  const [addonPreview, setAddonPreview] = useState<AddonPreview | null>(null);
  const [addonChecking, setAddonChecking] = useState(false);
  const [addonCommitting, setAddonCommitting] = useState(false);
  const [transferSending, setTransferSending] = useState(false);
  const [lines, setLines] = useState<DetailService[]>([]);
  const [readOnly, setReadOnly] = useState(false);
  const [canSend, setCanSend] = useState(false);
  const [handoffPending, setHandoffPending] = useState(booking.handoffStatus === 'pending');
  const [displayEndTime, setDisplayEndTime] = useState(booking.endTime);
  const [staffPhase, setStaffPhase] = useState(booking.staffPhase ?? 'scheduled');
  const [phaseSaving, setPhaseSaving] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const busy = loading || sending || phaseSaving || addonChecking || addonCommitting || transferSending;
  const actionable = verified && !readOnly && canSend;
  const requestClose = () => { if (!actionLock.current) onClose(); };
  const beginAction = () => {
    if (!actionable || busy || actionLock.current) return false;
    actionLock.current = true;
    return true;
  };

  const selectedCount = useMemo(
    () => lines.filter((l) => l.selected).reduce((n, l) => n + l.qty, 0),
    [lines],
  );

  const loadDetail = useCallback(async () => {
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setLoading(true);
    setVerified(false);
    setDetailError('');
    setConfirmOpen(false);
    setAddonCandidate(null);
    setAddonPreview(null);
    try {
      const res = await fetch(`/api/employee-portal/bookings/${booking.bookingId}`, {
        cache: 'no-store', signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error('تعذر تحميل تفاصيل الحجز');
      const detail = data?.booking;
      if (!detail || detail.bookingId !== booking.bookingId ||
        typeof detail.canSend !== 'boolean' || typeof detail.readOnly !== 'boolean' ||
        !['none', 'pending', 'charged'].includes(detail.handoffStatus) ||
        !['scheduled', 'arrived', 'in_service', 'finished'].includes(detail.staffPhase) ||
        !Array.isArray(detail.services) || !detail.services.every((line: DetailService) => line &&
          Number.isInteger(line.proId) && line.proId > 0 && typeof line.name === 'string' &&
          Number.isFinite(line.qty) && line.qty > 0 && line.source === 'booked')) {
        throw new Error('تعذر التحقق من تفاصيل الحجز المحدد');
      }
      if (controller.signal.aborted || !mounted.current) return;
      setLines(detail.services.map((line: DetailService) => ({
        proId: line.proId, name: line.name, qty: line.qty, source: 'booked', selected: true,
      })));
      setDisplayEndTime(detail.endTime || booking.endTime);
      setStaffPhase(detail.staffPhase);
      setCanSend(detail.canSend);
      setReadOnly(detail.readOnly);
      setHandoffPending(detail.handoffStatus === 'pending');
      setVerified(true);
    } catch (err) {
      if (!controller.signal.aborted && mounted.current) {
        setLines([]);
        setCanSend(false);
        setDetailError(err instanceof Error ? err.message : 'تعذر تحميل تفاصيل الحجز');
      }
    } finally {
      if (detailRequest.current === controller && !controller.signal.aborted && mounted.current) setLoading(false);
    }
  }, [booking.bookingId, booking.endTime]);

  useEffect(() => {
    void loadDetail();
    return () => detailRequest.current?.abort();
  }, [loadDetail]);

  useEffect(() => {
    if (!catalogOpen || !verified) return;
    const controller = new AbortController();
    setCatalog([]);
    setCatalogError('');
    setCatalogLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/employee-portal/services?q=${encodeURIComponent(catalogQuery)}`, {
          cache: 'no-store', signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok || !Array.isArray(data.services)) throw new Error('تعذر تحميل الخدمات');
        if (!controller.signal.aborted) setCatalog(data.services);
      } catch {
        if (!controller.signal.aborted) setCatalogError('تعذر تحميل الخدمات. أعد المحاولة.');
      } finally {
        if (!controller.signal.aborted) setCatalogLoading(false);
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [catalogOpen, catalogQuery, catalogAttempt, verified]);

  async function advancePhase(action: 'arrive' | 'start' | 'finish') {
    const next = staffPhase === 'scheduled' ? 'arrive' : staffPhase === 'arrived' ? 'start' : staffPhase === 'in_service' ? 'finish' : null;
    if (handoffPending || next !== action || !beginAction()) return;
    setPhaseSaving(true);
    setError('');
    try {
      const res = await fetch('/api/employee-portal/bookings/' + booking.bookingId + '/lifecycle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || 'تعذر تحديث حالة الخدمة');
      if (result.ok !== true || result.phase !== ({ arrive: 'arrived', start: 'in_service', finish: 'finished' }[action])) throw new Error('تعذر تأكيد مرحلة الخدمة');
      setStaffPhase(result.phase);
      await loadDetail();
      setToast(action === 'arrive' ? 'تم تأكيد وصول العميل'
        : action === 'start' ? 'تم تسجيل بدء الخدمة'
        : 'تم تأكيد انتهاء الخدمة — جاهزة للإرسال للكاشير');
      onSent();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث حالة الخدمة');
    } finally {
      actionLock.current = false;
      setPhaseSaving(false);
    }
  }

  async function checkAddon(service: CatalogService) {
    if (!beginAction()) return;
    setError('');
    setToast('');
    setAddonCandidate(service);
    setAddonPreview(null);
    setAddonChecking(true);
    try {
      const res = await fetch(
        '/api/employee-portal/bookings/' + booking.bookingId + '/addon?proId=' + service.proId,
        { cache: 'no-store' },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر التحقق من وقت الخدمة');
      if (typeof data.available !== 'boolean' || !Number.isFinite(data.durationMinutes) ||
        typeof data.expectedEndAt !== 'string' || typeof data.proposedEndAt !== 'string' || !Array.isArray(data.alternatives)) throw new Error('تعذر التحقق من وقت الخدمة');
      setAddonPreview(data as AddonPreview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر التحقق — راجع الكاشير');
    } finally {
      actionLock.current = false;
      setAddonChecking(false);
    }
  }

  async function confirmAddon() {
    if (!addonCandidate || !addonPreview?.available || !beginAction()) return;
    setError('');
    setAddonCommitting(true);
    try {
      const res = await fetch(
        '/api/employee-portal/bookings/' + booking.bookingId + '/addon',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            proId: addonCandidate.proId,
            expectedEndAt: addonPreview.expectedEndAt,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok || data.ok !== true) throw new Error(data.error || 'تعذر حجز وقت الخدمة');
      // The service is not selected until the server has saved a real slot.
      setAddonCandidate(null);
      setAddonPreview(null);
      setCatalogOpen(false);
      setCatalogQuery('');
      await loadDetail();
      setToast('تم حجز وقت الخدمة الإضافية وتحديث موعد العميل');
      onSent();
    } catch (err) {
      setAddonPreview(null);
      setError(err instanceof Error ? err.message : 'الوقت لم يعد متاحًا — أعد فحص الخدمة');
    } finally {
      actionLock.current = false;
      setAddonCommitting(false);
    }
  }

  async function requestCashierTransfer() {
    if (!addonCandidate || !addonPreview || addonPreview.available || !beginAction()) return;
    setError('');
    setTransferSending(true);
    try {
      const res = await fetch(
        '/api/employee-portal/bookings/' + booking.bookingId + '/addon/transfer-request',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ proId: addonCandidate.proId }),
        },
      );
      const data = await res.json();
      if (!res.ok || data.ok !== true) throw new Error(data.error || 'تعذر طلب مساعدة الكاشير');
      setAddonCandidate(null);
      setAddonPreview(null);
      setCatalogOpen(false);
      setToast('اتبعث طلب الخدمة الإضافية للكاشير — الخدمة لم تُحجز لسه');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال الطلب');
    } finally {
      actionLock.current = false;
      setTransferSending(false);
    }
  }

  function formatCandidateTime(iso: string) {
    const date = new Date(iso);
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit',
    }).format(date);
  }

  const muted = !actionable;
  const canHandoff = actionable && !busy && staffPhase === 'finished' && selectedCount > 0;

  async function submitHandoff() {
    if (!confirmOpen || !canHandoff || !beginAction()) return;
    setSending(true);
    setError('');
    try {
      const services = lines
        .filter((l) => l.selected)
        .map((l) => ({
          proId: l.proId,
          qty: l.qty,
          source: l.source,
        }));
      const res = await fetch(`/api/employee-portal/bookings/${booking.bookingId}/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ services }),
      });
      const data = await res.json();
      if (!res.ok || data.ok !== true) throw new Error(data.error || 'تعذر تأكيد الإرسال');
      setToast('اتبعت للكاشير — في انتظار التحصيل');
      setConfirmOpen(false);
      setHandoffPending(true);
      onSent();
      // Keep confirmation visible until the employee closes the sheet.
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر الإرسال');
      setConfirmOpen(false);
    } finally {
      actionLock.current = false;
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" dir="rtl">
      <button type="button" aria-label="إغلاق" className="absolute inset-0" onClick={requestClose} disabled={busy && !loading} />
      <div role="dialog" aria-modal="true" aria-label="تفاصيل الحجز" className="relative z-10 flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-border bg-background shadow-2xl sm:rounded-3xl">
        <header className="shrink-0 border-b border-border px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-lg font-extrabold tracking-wide" dir="ltr">
                {booking.startTime}
                {displayEndTime ? (
                  <span className="text-sm font-semibold text-muted-foreground"> – {displayEndTime}</span>
                ) : null}
              </p>
              <p className="mt-1 text-sm font-bold text-warning">{booking.firstName}</p>
              {booking.branchName ? (
                <p className="mt-0.5 text-xs text-muted-foreground">{booking.branchName}</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={requestClose} disabled={busy && !loading}
              className="min-h-11 rounded-xl border border-border px-3 py-1.5 text-sm text-foreground disabled:opacity-50"
            >
              رجوع
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {toast ? (
            <p role="status" className="rounded-xl border border-success/30 bg-success-soft px-3 py-2 text-sm text-success">
              {toast}
            </p>
          ) : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {detailError && <div role="alert" className="space-y-2 rounded-xl border border-destructive/25 bg-destructive-soft p-3 text-sm text-destructive"><p>{detailError}</p><button type="button" disabled={busy} onClick={() => void loadDetail()} className="min-h-11 rounded-lg border border-border bg-card px-3 text-foreground">إعادة تحميل التفاصيل</button></div>}
          {loading ? <p role="status" className="text-sm text-muted-foreground">جاري تحميل تفاصيل الحجز…</p> : null}

          {verified && !loading && readOnly ? (
            <p className="rounded-xl border border-border bg-surface-muted px-3 py-2 text-sm text-foreground">
              {booking.handoffStatus === 'charged' ? 'تم التحصيل — العرض فقط' : 'الحجز للعرض فقط — لا يمكن تعديله'}
            </p>
          ) : null}

          {verified && !loading ? (
            <section className="rounded-2xl border border-warning/20 bg-warning-soft p-3">
              <p className="mb-2 text-xs font-bold text-warning">حالة خدمة العميل</p>
              <div className="mb-3 flex flex-wrap gap-1.5 text-[11px]">
                {(['scheduled','arrived','in_service','finished'] as const).map((phase) => (
                  <span key={phase} aria-current={phase === staffPhase ? "step" : undefined} className={
                    "rounded-lg px-2 py-1 " +
                    (phase === staffPhase ? "bg-primary text-primary-foreground" : "bg-surface-muted text-muted-foreground")
                  }>
                    {{
                      scheduled: 'محجوز', arrived: 'وصل', in_service: 'جارٍ التنفيذ',
                      finished: 'تم التنفيذ',
                    }[phase]}
                  </span>
                ))}
              </div>
              {actionable && !handoffPending && staffPhase !== 'finished' ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void advancePhase(
                    staffPhase === 'scheduled' ? 'arrive' : staffPhase === 'arrived' ? 'start' : 'finish'
                  )}
                  className="w-full min-h-11 rounded-xl bg-primary px-3 py-2.5 text-sm font-bold text-primary-foreground disabled:opacity-50"
                >
                  {phaseSaving ? 'جاري الحفظ…' :
                    staffPhase === 'scheduled' ? 'تأكيد وصول العميل' :
                    staffPhase === 'arrived' ? 'بدء الخدمة' : 'إنهاء الخدمة'}
                </button>
              ) : (
                <p className="text-xs text-foreground">
                  {staffPhase === 'finished' ? 'الخدمة منتهية — راجع الخدمات قبل إرسالها للكاشير'
                    : handoffPending ? 'الطلب عند الكاشير بالفعل' : 'الحجز للعرض فقط'}
                </p>
              )}
            </section>
          ) : null}

          {verified && !loading ? (
            <section className="space-y-2">
              <h2 className="text-xs font-bold text-muted-foreground">الخدمات</h2>
              {lines.length === 0 ? (
                <p className="text-sm text-muted-foreground">مفيش خدمات محجوزة — أضف خدمة</p>
              ) : (
                <ul className="space-y-2">
                  {lines.map((line, idx) => (
                    <li
                      key={`${line.proId}-${idx}`}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface-muted px-3 py-2"
                    >
                      <label className="flex min-w-0 flex-1 items-center gap-2">
                        <input
                          type="checkbox"
                          disabled={muted || busy}
                          checked={line.selected}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setLines((prev) =>
                              prev.map((p, i) => (i === idx ? { ...p, selected: checked } : p)),
                            );
                          }}
                          className="h-5 w-5 accent-primary"
                        />
                        <span className="break-words text-sm font-semibold text-foreground">
                          {line.name}
                          {line.source === 'added' ? (
                            <span className="ms-2 rounded-full bg-warning-soft px-2 py-0.5 text-[10px] text-warning">
                              مضافة
                            </span>
                          ) : null}
                        </span>
                      </label>
                      <span className="text-xs text-muted-foreground">×{line.qty}</span>
                    </li>
                  ))}
                </ul>
              )}

              {!muted ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => { setCatalogOpen(v => !v); setAddonCandidate(null); setAddonPreview(null); }}
                  className="w-full min-h-11 rounded-xl border border-dashed border-border px-3 py-2 text-sm font-semibold text-warning"
                >
                  {catalogOpen ? 'إغلاق قائمة الإضافة' : 'إضافة خدمة'}
                </button>
              ) : null}

              {catalogOpen && !muted ? (
                <div className="space-y-2 rounded-2xl border border-border bg-surface-muted p-3">
                  <input
                    value={catalogQuery}
                    aria-label="بحث عن خدمة"
                    disabled={busy}
                    onChange={(e) => { setCatalog([]); setAddonCandidate(null); setAddonPreview(null); setCatalogQuery(e.target.value); }}
                    placeholder="بحث عن خدمة…"
                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-warning/40"
                  />
                  {catalogLoading ? <p role="status" className="text-xs text-muted-foreground">جاري البحث…</p> : catalogError ? <div role="alert" className="text-sm text-destructive">{catalogError} <button type="button" disabled={busy} onClick={() => setCatalogAttempt(v => v + 1)} className="min-h-11 underline">إعادة المحاولة</button></div> : catalog.length === 0 ? <p className="text-sm text-muted-foreground">لا توجد خدمات مطابقة</p> : null}
                  <ul className="max-h-40 space-y-1 overflow-y-auto">
                    {catalog.map((svc) => (
                      <li key={svc.proId}>
                        <button
                          type="button"
                          className="flex w-full items-center justify-between min-h-11 rounded-lg px-2 py-2 text-sm text-foreground hover:bg-surface-muted"
                          disabled={busy || catalogLoading}
                          onClick={() => void checkAddon(svc)}
                        >
                          <span>{svc.name}</span>
                          {svc.durationMinutes != null ? (
                            <span className="text-[11px] text-muted-foreground">{svc.durationMinutes} د</span>
                          ) : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {addonCandidate ? (
                <div className="space-y-3 rounded-2xl border border-warning/25 bg-warning-soft p-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-bold">{addonCandidate.name}</p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { setAddonCandidate(null); setAddonPreview(null); }}
                      className="min-h-11 rounded-lg border border-border px-3 text-xs text-foreground"
                    >إلغاء</button>
                  </div>
                  {addonChecking ? <p role="status" className="text-sm text-warning">جاري فحص وقت الخدمة والحجوزات التالية…</p> : null}
                  {addonPreview?.available ? (
                    <>
                      <p role="status" className="text-sm text-success">
                        الوقت متاح · {addonPreview.durationMinutes} دقيقة. اضغط للتأكيد وحجز الفترة الإضافية.
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void confirmAddon()}
                        className="w-full rounded-xl bg-success px-3 py-3 text-sm font-bold text-success-foreground disabled:opacity-50"
                      >
                        {addonCommitting ? 'جاري حجز الوقت…' : 'تأكيد وحجز وقت الخدمة'}
                      </button>
                    </>
                  ) : null}
                  {addonPreview && !addonPreview.available ? (
                    <div role="alert" className="space-y-2">
                      <p className="text-sm font-bold text-destructive">
                        مش متاح عندك وقت للخدمة دي — أولوية للحجوزات المؤكدة.
                      </p>
                      <p className="text-xs text-foreground">{addonPreview.reason}</p>
                      {addonPreview.alternatives.length > 0 ? (
                        <div className="space-y-2">
                          <p className="text-xs font-bold text-warning">أقرب موظفين متاحين (اقتراح غير محجوز):</p>
                          {addonPreview.alternatives.map((person) => (
                            <p key={person.empId} className="rounded-xl border border-border px-3 py-2 text-xs text-foreground">
                              {person.empName} · {formatCandidateTime(person.startAt)}
                            </p>
                          ))}
                        </div>
                      ) : <p className="text-xs text-muted-foreground">مفيش بديل مؤكد في المواعيد القريبة.</p>}
                      <p className="rounded-xl bg-warning-soft p-3 text-xs font-bold text-warning">
                        أولوية للحجوزات التالية. الطلب للكاشير لا يحجز الخدمة إلا بعد اعتماده.
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void requestCashierTransfer()}
                        className="w-full rounded-xl bg-primary px-3 py-3 text-sm font-bold text-primary-foreground disabled:opacity-50"
                      >
                        {transferSending ? 'جاري إرسال طلب المساعدة…' : 'إرسال طلب تحويل الخدمة للكاشير'}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>

        <footer className="shrink-0 border-t border-border px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <p className="mb-2 text-center text-xs text-muted-foreground">
            {!verified ? 'يلزم تحميل تفاصيل الحجز أولًا' : selectedCount > 0 ? `${selectedCount} خدمات مختارة` : 'اختَر خدمة واحدةً على الأقل'}
          </p>
          <button
            type="button"
            disabled={!canHandoff}
            onClick={() => setConfirmOpen(true)}
            className="w-full rounded-2xl bg-primary px-4 py-3 text-sm font-black text-primary-foreground disabled:opacity-40"
          >
            {!verified ? 'انتظر تحميل التفاصيل' : muted ? 'عرض فقط' : handoffPending ? 'تحديث الإرسال' : staffPhase === 'finished' ? 'مراجعة وإرسال للكاشير' : 'أنهِ الخدمة أولًا'}
          </button>
        </footer>
      </div>

      {confirmOpen ? (
        <div className="absolute inset-0 z-20 flex items-end justify-center bg-black/50 sm:items-center">
          <div className="m-3 w-full max-w-sm rounded-3xl border border-border bg-card p-4 shadow-2xl">
            <p className="text-sm font-bold text-foreground">
              هيتبعت للكاشير: {selectedCount} خدمات · لـ {booking.firstName} · {booking.startTime}
            </p>
            <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto text-sm text-muted-foreground">{lines.filter(line => line.selected).map((line, index) => <li key={index} className="break-words">{line.name} ×{line.qty}</li>)}</ul>
            <p className="mt-2 text-xs text-muted-foreground">الإرسال لا يعني تحصيل المبلغ. الكاشير يكمل العملية.</p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                disabled={!canHandoff}
                onClick={() => void submitHandoff()}
                className="flex-1 rounded-xl bg-primary py-2.5 text-sm font-black text-primary-foreground disabled:opacity-50"
              >
                {sending ? 'جاري الإرسال…' : 'تأكيد الإرسال'}
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => setConfirmOpen(false)}
                className="rounded-xl border border-border px-4 py-2.5 text-sm text-foreground"
              >
                تعديل
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
