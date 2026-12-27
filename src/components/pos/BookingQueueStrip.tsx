'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellOff, CalendarClock, CheckCircle2, ChevronLeft, History, Link2, Loader2, RefreshCw, Scissors, Ticket } from 'lucide-react';
import { cn } from '@/lib/utils';
import { newBookingIds, type PosBookingQueueItem } from '@/lib/booking/posBookingQueueShared';
import { armPosBell, posBellOn, ringPosBell, setPosBellOn } from '@/lib/sound/posBookingBell';

type Props = {
  /** Only while a shift is open. */
  enabled: boolean;
  /** Tap on a booking: load it as a ready invoice. Resolves true when it loaded. */
  onOpen: (bookingId: number) => Promise<boolean | void> | boolean | void;
  openingId: number | null;
  /** Bump after a sale is saved so the charged booking leaves at once. */
  refreshKey?: number;
  /** The booking now loaded in the invoice, if any. */
  activeBookingId?: number | null;
};

const BLOCKED: Record<NonNullable<PosBookingQueueItem['blockedReason']>, string> = {
  no_client: 'من غير عميل',
  no_barber: 'من غير حلاق',
  no_services: 'من غير خدمات',
  pending_transfer: 'مستني قرار نقل خدمة',
  package: 'باكيدج، من الباكيدجات',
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
  return `${new Intl.NumberFormat('ar-EG-u-nu-latn', { maximumFractionDigits: 2 }).format(n)} ج`;
}

/** Bookings around now, ready to charge in one tap. Hidden when switched off or empty. */
export default function BookingQueueStrip({ enabled, onOpen, openingId, refreshKey = 0, activeBookingId = null }: Props) {
  const [items, setItems] = useState<PosBookingQueueItem[]>([]);
  const [featureOn, setFeatureOn] = useState(false);
  const [showUpcoming, setShowUpcoming] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Door bell for a booking that arrives after the POS opened (never on the first load).
  const [alertSound, setAlertSound] = useState(false);
  const [bellOn, setBellOn] = useState(true);
  const seenMax = useRef<number | null>(null);
  useEffect(() => { setBellOn(posBellOn()); armPosBell(); }, []);
  const toggleBell = () => { const next = !bellOn; setPosBellOn(next); setBellOn(next); if (next) ringPosBell(); };

  const refresh = useCallback(async () => {
    if (!enabled) { setItems([]); return; }
    setLoading(true);
    try {
      const res = await fetch('/api/pos/booking-queue', { cache: 'no-store' });
      if (!res.ok) throw new Error('failed');
      const data = (await res.json()) as { enabled?: boolean; items?: PosBookingQueueItem[]; alertSound?: boolean };
      setFeatureOn(data.enabled === true);
      const list = Array.isArray(data.items) ? data.items : [];
      setItems(list);
      setAlertSound(data.alertSound === true);
      const { fresh, nextMax } = newBookingIds(list, seenMax.current);
      seenMax.current = nextMax ?? seenMax.current ?? 0;
      if (fresh.length > 0 && data.alertSound === true) ringPosBell();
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
      activeBookingId={activeBookingId}
      bell={alertSound ? { on: bellOn, toggle: toggleBell } : null}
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
  /** The booking now loaded in the invoice, if any. */
  activeBookingId?: number | null;
  /** The new-booking bell's mute button, when the bell is switched on. */
  bell?: { on: boolean; toggle: () => void } | null;
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? '؟') + (parts[1]?.[0] ?? '');
}

function timeTone(item: PosBookingQueueItem): string {
  if (item.timing === 'upcoming') return 'bg-muted text-muted-foreground';
  if (item.minutesFromNow < -45) return 'bg-warning-soft text-warning';
  return 'bg-primary-soft text-primary';
}

/** The queue as drawn; no fetching, so it can be previewed and tested. */
export function BookingQueueView({ items, showUpcoming, onShowUpcoming: setShowUpcoming, loading, error, onRefresh, onOpen, openingId, activeBookingId = null, bell = null }: ViewProps) {
  const ready = items.filter((i) => i.timing === 'ready');
  const upcoming = items.filter((i) => i.timing === 'upcoming');
  if (ready.length === 0 && upcoming.length === 0) return null;
  const shown = showUpcoming ? upcoming : ready;
  const tab = (active: boolean) => cn(
    'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors',
    active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
  );

  return (
    <section aria-label="حجوزات للحساب" dir="rtl" className="shrink-0 border-b border-border bg-surface/80 px-3 py-2.5 backdrop-blur-sm md:px-4">
      <div className="mb-2 flex items-center gap-2">
        <span className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
          <CalendarClock className="h-4 w-4" />
          {ready.length > 0 ? (
            <span className="absolute -top-0.5 -end-0.5 flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary/60 motion-reduce:animate-none" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-primary" />
            </span>
          ) : null}
        </span>
        <span className="hidden text-sm font-bold sm:inline">حجوزات للحساب</span>
        <div role="tablist" className="flex gap-1 rounded-xl bg-muted p-1">
          <button type="button" role="tab" aria-selected={!showUpcoming} onClick={() => setShowUpcoming(false)} className={tab(!showUpcoming)}>
            جاهزة
            <span className={cn('rounded-full px-1.5 text-[11px] tabular-nums', !showUpcoming ? 'bg-primary text-primary-foreground' : 'bg-background')}>{ready.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={showUpcoming} onClick={() => setShowUpcoming(true)} className={tab(showUpcoming)}>
            جاية
            <span className="rounded-full bg-background px-1.5 text-[11px] tabular-nums">{upcoming.length}</span>
          </button>
        </div>
        {bell ? (
          <button
            type="button"
            aria-pressed={bell.on}
            aria-label={bell.on ? 'اقفل جرس الحجز الجديد' : 'شغّل جرس الحجز الجديد'}
            title={bell.on ? 'جرس الحجز الجديد شغال' : 'جرس الحجز الجديد مقفول'}
            onClick={bell.toggle}
            data-testid="pos-booking-bell"
            className="ms-auto flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {bell.on ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
          </button>
        ) : null}
        <button
          type="button"
          aria-label="تحديث الحجوزات"
          onClick={onRefresh}
          className={cn(bell ? '' : 'ms-auto', 'flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground')}
        >
          <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin motion-reduce:animate-none')} />
        </button>
      </div>
      {error ? <p className="mb-1 text-xs text-destructive">{error}</p> : null}
      {shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
          {showUpcoming ? 'مفيش حجوزات في الأربع ساعات الجاية' : 'مفيش حجز ميعاده جه في آخر 6 ساعات، شوف «جاية»'}
        </p>
      ) : (
        <ul className="-mx-1 flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-1 pb-1.5 scrollbar-luxury">
          {shown.map((item, index) => {
            const busy = openingId === item.bookingId;
            const active = activeBookingId === item.bookingId;
            const blocked = item.blockedReason != null;
            const disabled = busy || blocked || item.lockedByOther || (openingId != null && !busy);
            const extra = item.services.length - 2;
            return (
              <li
                key={item.bookingId}
                className="shrink-0 snap-start animate-in fade-in slide-in-from-bottom-1 fill-mode-both motion-reduce:animate-none"
                style={{ animationDelay: `${Math.min(index, 6) * 40}ms` }}
              >
                <button
                  type="button"
                  disabled={disabled}
                  aria-busy={busy}
                  onClick={() => void onOpen(item.bookingId)}
                  title={blocked ? BLOCKED[item.blockedReason!] : 'افتح الفاتورة جاهزة'}
                  className={cn(
                    'group relative flex w-60 flex-col gap-2 overflow-hidden rounded-2xl border bg-card p-3 text-right shadow-sm',
                    'transition-[transform,box-shadow,border-color] duration-150 ease-out',
                    'hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 active:scale-[0.98]',
                    'focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40',
                    'disabled:cursor-not-allowed disabled:hover:translate-y-0 disabled:hover:shadow-sm motion-reduce:transition-none',
                    active ? 'border-primary ring-2 ring-primary/25'
                      : blocked || item.lockedByOther ? 'border-border opacity-70'
                        : item.timing === 'ready' ? 'border-primary/25 hover:border-primary/60' : 'border-border hover:border-primary/40',
                  )}
                >
                  <span aria-hidden className={cn('absolute inset-y-0 start-0 w-1', item.timing === 'ready' && !blocked ? 'bg-primary' : 'bg-border')} />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xl font-bold leading-none tabular-nums" dir="ltr">{item.startTime}</span>
                    <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-bold', timeTone(item))}>
                      {queueTimeLabel(item.minutesFromNow)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand">
                      {initials(item.clientName)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-bold">{item.clientName}</span>
                      <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                        <Scissors className="h-3 w-3 shrink-0" /> {item.empName}
                      </span>
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {item.services.slice(0, 2).map((name, i) => (
                      <span key={i} className="max-w-[9rem] truncate rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold">{name}</span>
                    ))}
                    {extra > 0 ? <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground">+{extra}</span> : null}
                  </div>
                  {item.heldVoucherCount > 0 || item.hasReferralCode ? (
                    <div className="flex flex-wrap gap-1">
                      {item.heldVoucherCount > 0 ? (
                        <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-success-soft px-1.5 py-0.5 text-[11px] font-bold text-success">
                          <Ticket className="h-3 w-3 shrink-0" /> {item.heldVoucherLabel ?? 'قسيمة CUT CLUB'}
                        </span>
                      ) : null}
                      {item.hasReferralCode ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-info-soft px-1.5 py-0.5 text-[11px] font-bold text-info">
                          <Link2 className="h-3 w-3" /> كود دعوة
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/70 pt-2">
                    <span className="text-sm font-bold tabular-nums">{money(item.bookedTotal)}</span>
                    {busy ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary">
                        <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> بجهز الفاتورة
                      </span>
                    ) : active ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-primary">
                        <CheckCircle2 className="h-3.5 w-3.5" /> في الفاتورة دلوقتي
                      </span>
                    ) : blocked ? (
                      <span className="text-[11px] font-semibold text-warning">{BLOCKED[item.blockedReason!]} · يدوي</span>
                    ) : item.lockedByOther ? (
                      <span className="text-[11px] font-semibold text-warning">مفتوح على جهاز تاني</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-primary opacity-80 transition-opacity group-hover:opacity-100">
                        {item.handoffId ? <History className="h-3.5 w-3.5" /> : null}
                        {item.handoffId ? 'كمّل الفاتورة' : 'افتح الفاتورة'}
                        <ChevronLeft className="h-3.5 w-3.5 transition-transform group-hover:-translate-x-0.5" />
                      </span>
                    )}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
