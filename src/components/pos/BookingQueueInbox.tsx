'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellOff, CalendarClock, CheckCircle2, ChevronLeft, History, Link2, Loader2, RefreshCw, Scissors, Ticket } from 'lucide-react';
import { cn } from '@/lib/utils';
import { newBookingIds, type PosBookingQueueItem } from '@/lib/booking/posBookingQueueShared';
import { armPosBell, posBellOn, ringPosBell, setPosBellOn } from '@/lib/sound/posBookingBell';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';

/**
 * POS bookings queue, kept out of the way: one small button with a count
 * (next to «وارد الحلاقين») opens a side panel with the bookings.
 * The page owns one queue (useBookingQueue) so the button can show in the
 * phone and the desktop layout while fetching and ringing only once.
 */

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

export type BookingQueueState = {
  /** Switch on and a shift open. */
  visible: boolean;
  items: PosBookingQueueItem[];
  loading: boolean;
  error: string;
  refresh: () => void;
  /** A booking came in since the cashier last opened the panel. */
  hasNew: boolean;
  markSeen: () => void;
  /** The new-booking bell's mute button, when the bell is switched on. */
  bell: { on: boolean; toggle: () => void } | null;
};

/** Fetches the queue every 20 s while a shift is open, and rings for a new booking. */
export function useBookingQueue(enabled: boolean, refreshKey = 0): BookingQueueState {
  const [items, setItems] = useState<PosBookingQueueItem[]>([]);
  const [featureOn, setFeatureOn] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [hasNew, setHasNew] = useState(false);
  // Door bell for a booking that arrives after the POS opened (never on the first load).
  const [alertSound, setAlertSound] = useState(false);
  const [bellOn, setBellOn] = useState(true);
  const seenMax = useRef<number | null>(null);
  useEffect(() => { setBellOn(posBellOn()); armPosBell(); }, []);
  const toggleBell = useCallback(() => {
    setBellOn((prev) => { const next = !prev; setPosBellOn(next); if (next) ringPosBell(); return next; });
  }, []);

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
      if (fresh.length > 0) {
        setHasNew(true);
        if (data.alertSound === true) ringPosBell();
      }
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

  const refreshNow = useCallback(() => void refresh(), [refresh]);
  const markSeen = useCallback(() => setHasNew(false), []);
  return {
    visible: enabled && featureOn,
    items,
    loading,
    error,
    refresh: refreshNow,
    hasNew,
    markSeen,
    bell: alertSound ? { on: bellOn, toggle: toggleBell } : null,
  };
}

/** The small button. Hidden when the switch is off or there are no bookings around now. */
export function BookingQueueButton({ queue, onClick, className }: { queue: Pick<BookingQueueState, 'visible' | 'items' | 'hasNew'>; onClick: () => void; className?: string }) {
  if (!queue.visible) return null;
  const ready = queue.items.filter((i) => i.timing === 'ready').length;
  const upcoming = queue.items.filter((i) => i.timing === 'upcoming').length;
  if (ready === 0 && upcoming === 0) return null;
  const label = ready > 0 ? `حجوزات جاهزة للحساب: ${ready}` : `حجوزات جاية: ${upcoming}`;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      data-testid="pos-booking-queue-button"
      dir="rtl"
      className={cn(
        'relative inline-flex min-h-10 items-center gap-2 rounded-xl border px-3 py-2 text-sm font-bold transition-colors',
        'focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40',
        ready > 0
          ? 'border-primary/30 bg-primary-soft text-primary hover:bg-primary/15'
          : 'border-border bg-card text-foreground hover:bg-muted',
        className,
      )}
    >
      <CalendarClock className="h-4 w-4 shrink-0" />
      <span>حجوزات</span>
      {ready > 0 ? (
        <span className="rounded-full bg-primary px-1.5 text-xs tabular-nums text-primary-foreground">{ready}</span>
      ) : (
        <span className="rounded-full bg-muted px-1.5 text-xs font-semibold tabular-nums text-muted-foreground">{upcoming} جاية</span>
      )}
      {queue.hasNew ? (
        <span aria-hidden className="absolute -top-1 -end-1 flex h-3 w-3">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary/60 motion-reduce:animate-none" />
          <span className="relative inline-flex h-3 w-3 rounded-full border-2 border-card bg-primary" />
        </span>
      ) : null}
    </button>
  );
}

type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  queue: BookingQueueState;
  /** Tap on a booking: load it as a ready invoice. Resolves true when it loaded. */
  onOpen: (bookingId: number) => Promise<boolean | void> | boolean | void;
  openingId: number | null;
  /** The booking now loaded in the invoice, if any. */
  activeBookingId?: number | null;
};

/** The side panel. Closes by itself once a booking is loaded into the invoice. */
export function BookingQueueSheet({ open, onOpenChange, queue, onOpen, openingId, activeBookingId = null }: SheetProps) {
  // null = the cashier hasn't picked a tab: show «جاية» only when nothing is ready yet.
  const [tabChoice, setTabChoice] = useState<boolean | null>(null);
  const ready = queue.items.filter((i) => i.timing === 'ready').length;
  const showUpcoming = tabChoice ?? ready === 0;
  const change = (next: boolean) => { if (!next) setTabChoice(null); onOpenChange(next); };

  const handleOpen = async (bookingId: number) => {
    const loaded = await onOpen(bookingId);
    if (loaded !== false) change(false);
  };

  return (
    <Drawer open={open && queue.visible} onOpenChange={change}>
      <DrawerContent side="start" size="sm" dir="rtl" aria-describedby={undefined}>
        <DrawerHeader className="flex-row items-center gap-2 px-4 py-3 pe-12">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
            <CalendarClock className="h-4 w-4" />
          </span>
          <DrawerTitle className="text-base font-bold">حجوزات للحساب</DrawerTitle>
          <div className="ms-auto flex items-center gap-1">
            {queue.bell ? (
              <button
                type="button"
                aria-pressed={queue.bell.on}
                aria-label={queue.bell.on ? 'اقفل جرس الحجز الجديد' : 'شغّل جرس الحجز الجديد'}
                title={queue.bell.on ? 'جرس الحجز الجديد شغال' : 'جرس الحجز الجديد مقفول'}
                onClick={queue.bell.toggle}
                data-testid="pos-booking-bell"
                className="flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {queue.bell.on ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
              </button>
            ) : null}
            <button
              type="button"
              aria-label="تحديث الحجوزات"
              onClick={queue.refresh}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <RefreshCw className={cn('h-4 w-4', queue.loading && 'animate-spin motion-reduce:animate-none')} />
            </button>
          </div>
        </DrawerHeader>
        <DrawerBody className="px-3 py-3 md:px-4">
          <BookingQueueList
            items={queue.items}
            showUpcoming={showUpcoming}
            onShowUpcoming={setTabChoice}
            error={queue.error}
            onOpen={handleOpen}
            openingId={openingId}
            activeBookingId={activeBookingId}
          />
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

type ListProps = {
  items: PosBookingQueueItem[];
  showUpcoming: boolean;
  onShowUpcoming: (v: boolean) => void;
  error: string;
  onOpen: (bookingId: number) => void | Promise<void>;
  openingId: number | null;
  activeBookingId?: number | null;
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

/** The list as drawn; no fetching, so it can be previewed and tested. */
export function BookingQueueList({ items, showUpcoming, onShowUpcoming: setShowUpcoming, error, onOpen, openingId, activeBookingId = null }: ListProps) {
  const ready = items.filter((i) => i.timing === 'ready');
  const upcoming = items.filter((i) => i.timing === 'upcoming');
  const shown = showUpcoming ? upcoming : ready;
  const tab = (active: boolean) => cn(
    'inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold transition-colors',
    active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
  );

  return (
    <div dir="rtl" className="flex flex-col gap-3">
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
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          {showUpcoming ? 'مفيش حجوزات في الأربع ساعات الجاية' : 'مفيش حجز ميعاده جه في آخر 6 ساعات، شوف «جاية»'}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {shown.map((item) => {
            const busy = openingId === item.bookingId;
            const active = activeBookingId === item.bookingId;
            const blocked = item.blockedReason != null;
            const disabled = busy || blocked || item.lockedByOther || (openingId != null && !busy);
            const extra = item.services.length - 3;
            return (
              <li key={item.bookingId}>
                <button
                  type="button"
                  disabled={disabled}
                  aria-busy={busy}
                  onClick={() => void onOpen(item.bookingId)}
                  title={blocked ? BLOCKED[item.blockedReason!] : 'افتح الفاتورة جاهزة'}
                  className={cn(
                    'group relative flex w-full flex-col gap-2 overflow-hidden rounded-2xl border bg-card p-3 ps-4 text-right shadow-xs',
                    'transition-[box-shadow,border-color] duration-150 ease-out hover:shadow-md active:scale-[0.99]',
                    'focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40',
                    'disabled:cursor-not-allowed disabled:hover:shadow-xs motion-reduce:transition-none',
                    active ? 'border-primary ring-2 ring-primary/25'
                      : blocked || item.lockedByOther ? 'border-border opacity-70'
                        : item.timing === 'ready' ? 'border-primary/25 hover:border-primary/60' : 'border-border hover:border-primary/40',
                  )}
                >
                  <span aria-hidden className={cn('absolute inset-y-0 start-0 w-1', item.timing === 'ready' && !blocked ? 'bg-primary' : 'bg-border')} />
                  <div className="flex items-center gap-3">
                    <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand">
                      {initials(item.clientName)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-foreground">{item.clientName}</span>
                      <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                        <Scissors className="h-3 w-3 shrink-0" /> {item.empName}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <span className="text-lg font-bold leading-none tabular-nums text-foreground" dir="ltr">{item.startTime}</span>
                      <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-bold', timeTone(item))}>
                        {queueTimeLabel(item.minutesFromNow)}
                      </span>
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {item.services.slice(0, 3).map((name, i) => (
                      <span key={i} className="max-w-[10rem] truncate rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold text-foreground">{name}</span>
                    ))}
                    {extra > 0 ? <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground">+{extra}</span> : null}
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
                  <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2">
                    <span className="text-sm font-bold tabular-nums text-foreground">{money(item.bookedTotal)}</span>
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
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-primary">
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
    </div>
  );
}
