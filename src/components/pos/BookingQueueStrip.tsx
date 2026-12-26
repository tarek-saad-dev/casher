'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, History, Link2, Loader2, RefreshCw, Ticket } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { PosBookingQueueItem } from '@/lib/booking/posBookingQueueShared';

type Props = {
  /** Only while a shift is open. */
  enabled: boolean;
  /** Tap on a booking: load it as a ready invoice. Resolves true when it loaded. */
  onOpen: (bookingId: number) => Promise<boolean | void> | boolean | void;
  openingId: number | null;
  /** Bump after a sale is saved so the charged booking leaves at once. */
  refreshKey?: number;
};

const BLOCKED: Record<NonNullable<PosBookingQueueItem['blockedReason']>, string> = {
  no_client: 'من غير عميل',
  no_barber: 'من غير حلاق',
  no_services: 'من غير خدمات',
  pending_transfer: 'مستني قرار نقل خدمة',
};

export function queueTimeLabel(minutesFromNow: number): string {
  if (minutesFromNow > 0) {
    if (minutesFromNow < 60) return `كمان ${minutesFromNow} د`;
    const h = Math.floor(minutesFromNow / 60);
    const m = minutesFromNow % 60;
    return m ? `كمان ${h} س ${m} د` : `كمان ${h} س`;
  }
  const ago = -minutesFromNow;
  if (ago < 1) return 'دلوقتي';
  if (ago < 60) return `بدأ من ${ago} د`;
  const h = Math.floor(ago / 60);
  const m = ago % 60;
  return m ? `بدأ من ${h} س ${m} د` : `بدأ من ${h} س`;
}

function money(n: number): string {
  return `${new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 }).format(n)} ج`;
}

/** Bookings around now, ready to charge in one tap. Hidden when switched off or empty. */
export default function BookingQueueStrip({ enabled, onOpen, openingId, refreshKey = 0 }: Props) {
  const [items, setItems] = useState<PosBookingQueueItem[]>([]);
  const [featureOn, setFeatureOn] = useState(false);
  const [showUpcoming, setShowUpcoming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!enabled) { setItems([]); return; }
    setLoading(true);
    try {
      const res = await fetch('/api/pos/booking-queue', { cache: 'no-store' });
      if (!res.ok) throw new Error('failed');
      const data = (await res.json()) as { enabled?: boolean; items?: PosBookingQueueItem[] };
      setFeatureOn(data.enabled === true);
      setItems(Array.isArray(data.items) ? data.items : []);
      setError('');
    } catch {
      setError('تعذر تحديث الحجوزات');
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void refresh();
    if (!enabled) return;
    const id = window.setInterval(() => void refresh(), 20_000);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => { window.clearInterval(id); window.removeEventListener('focus', onFocus); };
  }, [enabled, refresh, refreshKey]);

  if (!enabled || !featureOn) return null;
  return (
    <BookingQueueView
      items={items}
      showUpcoming={showUpcoming}
      onShowUpcoming={setShowUpcoming}
      loading={loading}
      error={error}
      onRefresh={() => void refresh()}
      onOpen={onOpen}
      openingId={openingId}
    />
  );
}

type ViewProps = {
  items: PosBookingQueueItem[];
  showUpcoming: boolean;
  onShowUpcoming: (v: boolean) => void;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onOpen: Props['onOpen'];
  openingId: number | null;
};

/** The queue as drawn; no fetching, so it can be previewed and tested. */
export function BookingQueueView({ items, showUpcoming, onShowUpcoming: setShowUpcoming, loading, error, onRefresh, onOpen, openingId }: ViewProps) {
  const ready = items.filter((i) => i.timing === 'ready');
  const upcoming = items.filter((i) => i.timing === 'upcoming');
  if (ready.length === 0 && upcoming.length === 0) return null;
  const shown = showUpcoming ? upcoming : ready;

  return (
    <section aria-label="حجوزات للحساب" dir="rtl" className="shrink-0 border-b border-border bg-card px-3 py-2 md:px-4">
      <div className="mb-2 flex items-center gap-2">
        <CalendarClock className="h-4 w-4 shrink-0 text-primary" />
        <div className="flex gap-1 rounded-lg bg-muted p-0.5 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setShowUpcoming(false)}
            className={cn('rounded-md px-2.5 py-1 transition', !showUpcoming ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground')}
          >
            جاهزة للحساب ({ready.length})
          </button>
          <button
            type="button"
            onClick={() => setShowUpcoming(true)}
            className={cn('rounded-md px-2.5 py-1 transition', showUpcoming ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground')}
          >
            جاية ({upcoming.length})
          </button>
        </div>
        <button
          type="button"
          aria-label="تحديث الحجوزات"
          onClick={onRefresh}
          className="ms-auto rounded-lg p-1.5 text-muted-foreground hover:bg-muted"
        >
          <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
        </button>
      </div>
      {error ? <p className="mb-1 text-xs text-destructive">{error}</p> : null}
      {shown.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">
          {showUpcoming ? 'مفيش حجوزات جاية في الأربع ساعات الجاية' : 'مفيش حجوزات جاهزة دلوقتي'}
        </p>
      ) : (
        <ul className="flex gap-2 overflow-x-auto pb-1 scrollbar-luxury">
          {shown.map((item) => {
            const busy = openingId === item.bookingId;
            const blocked = item.blockedReason != null;
            const disabled = busy || blocked || item.lockedByOther || (openingId != null && !busy);
            const late = item.minutesFromNow < -45;
            return (
              <li key={item.bookingId} className="shrink-0">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void onOpen(item.bookingId)}
                  title={blocked ? BLOCKED[item.blockedReason!] : 'افتح الفاتورة جاهزة'}
                  className={cn(
                    'flex w-56 flex-col gap-1 rounded-xl border bg-background px-3 py-2 text-right transition',
                    'hover:border-primary/50 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-60',
                    item.timing === 'ready' && !blocked ? 'border-primary/30' : 'border-border',
                  )}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-lg font-bold tabular-nums" dir="ltr">{item.startTime}</span>
                    <span className={cn('text-[11px] font-semibold', late ? 'text-warning' : 'text-muted-foreground')}>
                      {queueTimeLabel(item.minutesFromNow)}
                    </span>
                  </div>
                  <span className="truncate text-sm font-bold">{item.clientName}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {item.empName} · {item.services.slice(0, 2).join('، ')}{item.services.length > 2 ? ` +${item.services.length - 2}` : ''}
                  </span>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold tabular-nums">{money(item.bookedTotal)}</span>
                    <span className="flex items-center gap-1">
                      {item.heldVoucherCount > 0 ? (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-success-soft px-1.5 py-0.5 text-[10px] font-bold text-success">
                          <Ticket className="h-3 w-3" /> قسيمة
                        </span>
                      ) : null}
                      {item.hasReferralCode ? (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-info-soft px-1.5 py-0.5 text-[10px] font-bold text-info">
                          <Link2 className="h-3 w-3" /> كود دعوة
                        </span>
                      ) : null}
                      {item.handoffId ? (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-warning-soft px-1.5 py-0.5 text-[10px] font-bold text-warning">
                          <History className="h-3 w-3" /> اتفتح قبل كده
                        </span>
                      ) : null}
                    </span>
                  </div>
                  {blocked ? <span className="text-[11px] text-warning">{BLOCKED[item.blockedReason!]} · حاسبه يدوي</span> : null}
                  {item.lockedByOther ? <span className="text-[11px] text-warning">مفتوح على جهاز تاني</span> : null}
                  {busy ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" /> بجهز الفاتورة…
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
