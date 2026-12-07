'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { MaskedPortalBooking } from '@/lib/employee-portal/bookingPrivacy';
import BookingHandoffSheet from './booking-handoff-sheet';

type Props = {
  initialBookings: MaskedPortalBooking[];
  statusLabels: Record<string, string>;
};

function staffPhaseLabel(phase: MaskedPortalBooking['staffPhase']): string {
  if (phase === 'arrived') return 'العميل وصل';
  if (phase === 'in_service') return 'جارٍ تنفيذ الخدمة';
  if (phase === 'finished') return 'انتهت الخدمة';
  return 'لم يبدأ';
}

function handoffBadge(status: MaskedPortalBooking['handoffStatus']): string | null {
  if (status === 'pending') return 'جاهز للكاشير';
  if (status === 'charged') return 'اتحاسب';
  return null;
}

function isBookingList(value: unknown): value is MaskedPortalBooking[] {
  return Array.isArray(value) && value.every(b => b && Number.isInteger(b.bookingId) &&
    typeof b.startTime === 'string' && typeof b.endTime === 'string' &&
    typeof b.status === 'string' && typeof b.firstName === 'string' &&
    (b.branchName === null || typeof b.branchName === 'string') &&
    Array.isArray(b.serviceNames) && b.serviceNames.every((name: unknown) => typeof name === 'string') &&
    ['none', 'pending', 'charged'].includes(b.handoffStatus) &&
    ['scheduled', 'arrived', 'in_service', 'finished'].includes(b.staffPhase));
}

export default function TodayBookingsClient({ initialBookings, statusLabels }: Props) {
  const [bookings, setBookings] = useState(initialBookings);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<MaskedPortalBooking | null>(null);
  const denied = useRef(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    request.current?.abort();
    request.current = null;
    setBookings(initialBookings);
    setSelected(null);
    setError('');
    setRefreshing(false);
    denied.current = false;
    return () => request.current?.abort();
  }, [initialBookings]);

  const refresh = useCallback(async (force = false) => {
    if (!force && (request.current || denied.current || document.visibilityState === 'hidden')) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setRefreshing(true);
    try {
      const res = await fetch('/api/employee-portal/bookings/today', { cache: 'no-store', signal: controller.signal });
      if (controller.signal.aborted) return;
      if (res.status === 401 || res.status === 403) {
        denied.current = true;
        setBookings([]);
        setSelected(null);
        setError('الجلسة غير متاحة. سجل الدخول أو غيّر كلمة المرور قبل متابعة الحجوزات.');
        return;
      }
      if (!res.ok) throw new Error('refresh_failed');
      const data = await res.json();
      if (controller.signal.aborted) return;
      if (!isBookingList(data?.bookings)) throw new Error('invalid_bookings');
      const next = data.bookings;
      setBookings(next);
      setSelected(previous => previous && next.some(b =>
        b.bookingId === previous.bookingId && !['cancelled', 'no_show'].includes(b.status.toLowerCase())
      ) ? previous : null);
      denied.current = false;
      setError('');
    } catch {
      if (!controller.signal.aborted) setError('تعذر تحديث القائمة. أعد المحاولة للتأكد من أحدث الحجوزات.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => void refresh(), 45_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      request.current?.abort();
    };
  }, [refresh]);

  const active = bookings.filter(b => !['cancelled', 'no_show'].includes(b.status.toLowerCase()));
  const inService = active.filter(b => b.staffPhase === 'in_service').length;
  const pendingCashier = active.filter(b => b.handoffStatus === 'pending').length;

  return (
    <section aria-label="قائمة حجوزات اليوم" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-foreground">حجوزات اليوم</h2>
          <p className="text-xs text-muted-foreground">{error ? 'حالة القائمة غير مؤكدة' : refreshing ? 'جاري تحديث القائمة…' : 'آخر قائمة مؤكدة'}</p>
        </div>
        <button type="button" disabled={refreshing} aria-busy={refreshing || undefined}
          onClick={() => void refresh(true)} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
          <RefreshCw aria-hidden="true" className={`size-4 ${refreshing ? 'animate-spin' : ''}`} />
          تحديث الحجوزات
        </button>
      </div>
      {error && <p role="alert" className="rounded-xl border border-destructive/25 bg-destructive-soft p-3 text-sm text-destructive">{error}{bookings.length > 0 ? ' البيانات المعروضة من آخر تحديث ناجح.' : ''}</p>}
      {!error && <dl className="grid grid-cols-3 gap-2">
        {[[ 'الحجوزات غير الملغاة', active.length ], [ 'جارٍ الخدمة', inService ], [ 'عند الكاشير', pendingCashier ]].map(([label, count]) =>
          <div key={label} className="min-w-0 rounded-xl border border-border bg-card p-2.5 sm:p-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-xl font-bold tabular-nums text-foreground">{count}</dd>
          </div>)}
      </dl>}
      {bookings.length === 0 && !error && !refreshing && (
        <div className="rounded-2xl border border-border bg-card p-5 text-center">
          <p className="text-sm font-semibold text-foreground">لا توجد حجوزات اليوم</p>
          <p className="mt-1 text-xs text-muted-foreground">ستظهر هنا الحجوزات الجديدة المعينة لك تلقائيًا</p>
        </div>
      )}
      {refreshing && <p role="status" className="sr-only">جاري تحديث الحجوزات</p>}
      <ul className="space-y-2">
        {bookings.map((b) => {
          const statusKey = b.status.toLowerCase();
          const label = statusLabels[statusKey] ?? b.status;
          const muted = statusKey === 'cancelled' || statusKey === 'no_show';
          const badge = handoffBadge(b.handoffStatus);
          const openable = !muted && !error;
          return (
            <li key={b.bookingId}>
              <button
                type="button"
                disabled={!openable}
                onClick={() => openable && setSelected(b)}
                className={`w-full rounded-2xl border px-4 py-3 text-right transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed ${
                  muted
                    ? 'cursor-not-allowed border-border bg-surface-muted text-muted-foreground'
                    : 'border-warning/15 bg-surface-muted text-foreground hover:border-warning/35'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-lg font-extrabold tracking-wide" dir="ltr">
                      {b.startTime}
                      {b.endTime ? (
                        <span className="text-sm font-semibold text-muted-foreground"> – {b.endTime}</span>
                      ) : null}
                    </p>
                    <p className="mt-1 break-words text-sm font-bold text-foreground">{b.firstName}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {b.serviceNames.length ? b.serviceNames.join(' · ') : 'خدمة'}
                      {b.branchName ? ` · ${b.branchName}` : ''}
                    </p>
                    <p className="mt-2 text-xs text-warning">{staffPhaseLabel(b.staffPhase)}</p>
                    {badge ? (
                      <p
                        className={`mt-2 inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                          b.handoffStatus === 'charged'
                            ? 'bg-success-soft text-success'
                            : 'bg-warning-soft text-warning'
                        }`}
                      >
                        {badge}
                      </p>
                    ) : null}
                  </div>
                  <span className="shrink-0 rounded-full border border-border bg-surface-muted px-2.5 py-1 text-[11px] font-semibold">
                    {label}
                  </span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>

      {selected ? (
        <BookingHandoffSheet
          booking={selected}
          open={Boolean(selected)}
          onClose={() => setSelected(null)}
          onSent={() => void refresh(true)}
        />
      ) : null}
    </section>
  );
}
