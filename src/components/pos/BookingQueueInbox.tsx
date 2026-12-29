'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, BellOff, CalendarClock, CheckCircle2, ChevronLeft, History, Link2, Loader2, RefreshCw, Scissors, Sparkles, Ticket, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { newBookingIds, type PosBookingQueueItem } from '@/lib/booking/posBookingQueueShared';
import { armPosBell, posBellOn, ringPosBell, setPosBellOn } from '@/lib/sound/posBookingBell';

/**
 * POS bookings queue as an "island" (owner request 2026-12-29): a small pill in
 * the middle of the team-attendance bar, so it takes no row of its own. It grows
 * for a few seconds when a booking comes in or its time arrives, and a tap opens
 * a glass pop-up with the next booking first. The page owns one queue
 * (useBookingQueue) so it fetches and rings only once.
 */

const BLOCKED: Record<NonNullable<PosBookingQueueItem['blockedReason']>, string> = {
  no_client: 'من غير عميل',
  no_barber: 'من غير حلاق',
  no_services: 'من غير خدمات',
  pending_transfer: 'مستني قرار نقل خدمة',
  package: 'باكيدج، من الباكيدجات',
};

const PEEK_MS = 6_000;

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

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** The booking to put first: the first ready one that opens in one tap, else the first ready, else the first coming. */
export function nextBooking(items: PosBookingQueueItem[]): PosBookingQueueItem | null {
  const ready = items.filter((i) => i.timing === 'ready');
  return ready.find((i) => i.blockedReason == null && !i.lockedByOther) ?? ready[0] ?? items.find((i) => i.timing === 'upcoming') ?? null;
}

/** Ids that became ready (or arrived ready) since the last list; none on the first load. */
export function newlyReadyIds(list: PosBookingQueueItem[], prevReady: Set<number> | null): number[] {
  if (prevReady === null) return [];
  return list.filter((i) => i.timing === 'ready' && !prevReady.has(i.bookingId)).map((i) => i.bookingId);
}

/** Centre of the pop-up (26rem, or the screen less 12 px each side), kept on screen. */
export function popupLeft(center: number, viewport: number): number {
  const half = Math.min(13 * 16, (viewport - 24) / 2);
  return Math.min(Math.max(center, 12 + half), viewport - 12 - half);
}

export type BookingQueueState = {
  /** Switch on and a shift open. */
  visible: boolean;
  items: PosBookingQueueItem[];
  loading: boolean;
  error: string;
  refresh: () => void;
  /** The booking the island announces for a few seconds, if any. */
  peek: PosBookingQueueItem | null;
  clearPeek: () => void;
  /** The new-booking bell's mute button, when the bell is switched on. */
  bell: { on: boolean; toggle: () => void } | null;
};

/** Fetches the queue every 20 s while a shift is open, rings for a new booking, and picks what the island announces. */
export function useBookingQueue(enabled: boolean, refreshKey = 0): BookingQueueState {
  const [items, setItems] = useState<PosBookingQueueItem[]>([]);
  const [featureOn, setFeatureOn] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [peekId, setPeekId] = useState<number | null>(null);
  // Door bell for a booking that arrives after the POS opened (never on the first load).
  const [alertSound, setAlertSound] = useState(false);
  const [bellOn, setBellOn] = useState(true);
  const seenMax = useRef<number | null>(null);
  const readySeen = useRef<Set<number> | null>(null);
  const peekTimer = useRef<number | null>(null);
  useEffect(() => { setBellOn(posBellOn()); armPosBell(); }, []);
  useEffect(() => () => { if (peekTimer.current) window.clearTimeout(peekTimer.current); }, []);
  const toggleBell = useCallback(() => {
    setBellOn((prev) => { const next = !prev; setPosBellOn(next); if (next) ringPosBell(); return next; });
  }, []);
  const clearPeek = useCallback(() => {
    if (peekTimer.current) window.clearTimeout(peekTimer.current);
    peekTimer.current = null;
    setPeekId(null);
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
      if (fresh.length > 0 && data.alertSound === true) ringPosBell();
      const due = newlyReadyIds(list, readySeen.current);
      readySeen.current = new Set(list.filter((i) => i.timing === 'ready').map((i) => i.bookingId));
      const announce = due[0] ?? fresh[0] ?? null;
      if (announce != null) {
        setPeekId(announce);
        if (peekTimer.current) window.clearTimeout(peekTimer.current);
        peekTimer.current = window.setTimeout(() => { peekTimer.current = null; setPeekId(null); }, PEEK_MS);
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
  return {
    visible: enabled && featureOn,
    items,
    loading,
    error,
    refresh: refreshNow,
    peek: peekId == null ? null : items.find((i) => i.bookingId === peekId) ?? null,
    clearPeek,
    bell: alertSound ? { on: bellOn, toggle: toggleBell } : null,
  };
}

type IslandProps = {
  queue: BookingQueueState;
  /** Tap on a booking: load it as a ready invoice. Resolves true when it loaded. */
  onOpen: (bookingId: number) => Promise<boolean | void> | boolean | void;
  openingId: number | null;
  /** The booking now loaded in the invoice, if any. */
  activeBookingId?: number | null;
};

/** The pill and its glass pop-up. Hidden when the switch is off or nothing is around now. */
export function BookingQueueIsland({ queue, onOpen, openingId, activeBookingId = null }: IslandProps) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; center: number } | null>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const ready = queue.items.filter((i) => i.timing === 'ready');
  const upcoming = queue.items.filter((i) => i.timing === 'upcoming');
  const next = nextBooking(queue.items);
  const show = queue.visible && queue.items.length > 0;
  const peek = queue.peek;

  const place = useCallback(() => {
    const r = pillRef.current?.getBoundingClientRect();
    if (r) setAnchor({ top: r.bottom + 8, center: r.left + r.width / 2 });
  }, []);
  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, place]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || pillRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); pillRef.current?.focus(); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey); };
  }, [open]);

  if (!show) return null;

  const toggle = () => { queue.clearPeek(); if (!open) place(); setOpen(!open); };
  const handleOpen = async (bookingId: number) => {
    const loaded = await onOpen(bookingId);
    if (loaded !== false) setOpen(false);
  };
  const shortText = ready.length > 0
    ? `${ready.length} ${ready.length === 1 ? 'حجز جاهز' : 'حجوزات جاهزة'}`
    : `${upcoming.length} ${upcoming.length === 1 ? 'حجز جاي' : 'حجوزات جاية'}`;
  const label = peek
    ? `وصل حجز: ${peek.clientName} الساعة ${peek.startTime} مع ${peek.empName}. دوس عشان تفتحه`
    : `${shortText}${next ? `، الجاي ${next.clientName} الساعة ${next.startTime}` : ''}`;

  return (
    <>
      <button
        ref={pillRef}
        type="button"
        onClick={toggle}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="pos-booking-island"
        dir="rtl"
        className={cn(
          'pointer-events-auto relative inline-flex max-w-[9.5rem] shrink items-center gap-2 overflow-hidden rounded-full border px-3 text-sm font-bold shadow-sm sm:max-w-[15rem] lg:max-w-[21rem] xl:max-w-[28rem]',
          'backdrop-blur-xl backdrop-saturate-150 transition-[height,padding,background-color,color] duration-300 ease-out motion-reduce:transition-none',
          'focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40',
          peek
            ? 'h-10 border-primary/40 bg-primary px-4 text-primary-foreground'
            : 'h-9 border-border/70 bg-card/85 text-foreground hover:bg-card md:h-8',
        )}
      >
        <span aria-hidden className="relative flex h-2.5 w-2.5 shrink-0">
          {ready.length > 0 || peek ? <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full motion-reduce:animate-none', peek ? 'bg-primary-foreground/70' : 'bg-primary/50')} /> : null}
          <span className={cn('relative inline-flex h-2.5 w-2.5 rounded-full', peek ? 'bg-primary-foreground' : ready.length > 0 ? 'bg-primary' : 'bg-muted-foreground')} />
        </span>
        {peek ? (
          <span className="truncate">
            وصل حجز: {peek.clientName} <span dir="ltr" className="tabular-nums">{peek.startTime}</span>
            <span className="hidden sm:inline"> مع {peek.empName}</span>
          </span>
        ) : (
          <span className="truncate">
            {shortText}
            {next ? (
              <span className="hidden font-semibold text-muted-foreground lg:inline">
                {' '}· الجاي {firstName(next.clientName)} <span dir="ltr" className="tabular-nums">{next.startTime}</span>
              </span>
            ) : null}
          </span>
        )}
      </button>
      {open && anchor && typeof document !== 'undefined'
        ? createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label="حجوزات للحساب"
            dir="rtl"
            data-testid="pos-booking-popup"
            style={{ top: anchor.top, left: popupLeft(anchor.center, window.innerWidth) }}
            className={cn(
              'fixed z-50 w-[min(26rem,calc(100vw-1.5rem))] -translate-x-1/2 overflow-hidden rounded-3xl border border-border/60 p-3',
              'bg-card/85 shadow-2xl ring-1 ring-primary/10 backdrop-blur-2xl backdrop-saturate-150',
              'animate-in fade-in zoom-in-95 slide-in-from-top-2 duration-200 motion-reduce:animate-none',
            )}
          >
            <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[inherit] bg-gradient-to-br from-card/70 via-transparent to-primary-soft/40" />
            <div className="relative">
              <BookingGlassList
                items={queue.items}
                next={next}
                error={queue.error}
                loading={queue.loading}
                onRefresh={queue.refresh}
                bell={queue.bell}
                onClose={() => setOpen(false)}
                onOpen={handleOpen}
                openingId={openingId}
                activeBookingId={activeBookingId}
              />
            </div>
          </div>,
          document.body,
        )
        : null}
    </>
  );
}

type ListProps = {
  items: PosBookingQueueItem[];
  next: PosBookingQueueItem | null;
  error: string;
  loading: boolean;
  onRefresh: () => void;
  bell: BookingQueueState['bell'];
  onClose: () => void;
  onOpen: (bookingId: number) => void | Promise<void>;
  openingId: number | null;
  activeBookingId?: number | null;
};

type RowState = { busy: boolean; active: boolean; blocked: boolean; disabled: boolean };
function rowState(item: PosBookingQueueItem, openingId: number | null, activeBookingId: number | null): RowState {
  const busy = openingId === item.bookingId;
  const active = activeBookingId === item.bookingId;
  const blocked = item.blockedReason != null;
  return { busy, active, blocked, disabled: busy || blocked || item.lockedByOther || (openingId != null && !busy) };
}

function StatusText({ item, s, strong = false }: { item: PosBookingQueueItem; s: RowState; strong?: boolean }) {
  if (s.busy) return <span className="inline-flex items-center gap-1 text-xs font-semibold text-primary"><Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> بجهز الفاتورة</span>;
  if (s.active) return <span className="inline-flex items-center gap-1 text-xs font-bold text-primary"><CheckCircle2 className="h-3.5 w-3.5" /> في الفاتورة دلوقتي</span>;
  if (s.blocked) return <span className="text-xs font-semibold text-warning">{BLOCKED[item.blockedReason!]} · يدوي</span>;
  if (item.lockedByOther) return <span className="text-xs font-semibold text-warning">مفتوح على جهاز تاني</span>;
  const text = item.handoffId ? 'كمّل الفاتورة' : 'افتح الفاتورة';
  return strong
    ? <span className="inline-flex min-h-10 items-center gap-1 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground shadow-sm">{item.handoffId ? <History className="h-4 w-4" /> : null}{text}<ChevronLeft className="h-4 w-4" /></span>
    : <span className="inline-flex items-center gap-0.5 text-xs font-bold text-primary">{item.timing === 'ready' ? 'افتح' : 'جاي'}<ChevronLeft className="h-3.5 w-3.5" /></span>;
}

/** The pop-up's content; no fetching, so it can be previewed and tested. */
export function BookingGlassList({ items, next, error, loading, onRefresh, bell, onClose, onOpen, openingId, activeBookingId = null }: ListProps) {
  const ready = items.filter((i) => i.timing === 'ready');
  const rest = items.filter((i) => i.bookingId !== next?.bookingId);
  const restReady = rest.filter((i) => i.timing === 'ready');
  const restComing = rest.filter((i) => i.timing === 'upcoming');
  const iconBtn = 'flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40';

  const row = (item: PosBookingQueueItem) => {
    const s = rowState(item, openingId, activeBookingId);
    return (
      <li key={item.bookingId}>
        <button
          type="button"
          disabled={s.disabled}
          aria-busy={s.busy}
          onClick={() => void onOpen(item.bookingId)}
          title={s.blocked ? BLOCKED[item.blockedReason!] : 'افتح الفاتورة جاهزة'}
          className={cn(
            'flex min-h-12 w-full items-center gap-3 rounded-xl border bg-card/70 px-3 py-2 text-right transition-colors hover:bg-card',
            'focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed',
            s.active ? 'border-primary' : 'border-border/60',
            (s.blocked || item.lockedByOther) && 'opacity-75',
          )}
        >
          <span className="w-12 shrink-0 text-sm font-bold tabular-nums text-foreground" dir="ltr">{item.startTime}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-bold text-foreground">{item.clientName}</span>
            <span className="block truncate text-xs text-muted-foreground">{item.empName} · {queueTimeLabel(item.minutesFromNow)} · {money(item.bookedTotal)}</span>
          </span>
          <span className="shrink-0"><StatusText item={item} s={s} /></span>
        </button>
      </li>
    );
  };

  return (
    <div className="flex max-h-[min(70vh,34rem)] flex-col gap-2">
      <div className="flex items-center gap-2 px-1">
        <CalendarClock className="h-4 w-4 text-primary" />
        <span className="text-sm font-bold text-foreground">حجوزات للحساب</span>
        <span className="rounded-full bg-primary px-1.5 text-xs font-bold tabular-nums text-primary-foreground">{ready.length}</span>
        <div className="ms-auto flex items-center">
          {bell ? (
            <button
              type="button"
              aria-pressed={bell.on}
              aria-label={bell.on ? 'اقفل جرس الحجز الجديد' : 'شغّل جرس الحجز الجديد'}
              title={bell.on ? 'جرس الحجز الجديد شغال' : 'جرس الحجز الجديد مقفول'}
              onClick={bell.toggle}
              data-testid="pos-booking-bell"
              className={iconBtn}
            >
              {bell.on ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
            </button>
          ) : null}
          <button type="button" aria-label="تحديث الحجوزات" onClick={onRefresh} className={iconBtn}>
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin motion-reduce:animate-none')} />
          </button>
          <button type="button" aria-label="اقفل" onClick={onClose} className={iconBtn}><X className="h-4 w-4" /></button>
        </div>
      </div>
      {error ? <p className="px-1 text-xs text-destructive">{error}</p> : null}
      <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1 pb-1">
        {next ? (() => {
          const s = rowState(next, openingId, activeBookingId);
          const extra = next.services.length - 2;
          return (
            <button
              type="button"
              disabled={s.disabled}
              aria-busy={s.busy}
              onClick={() => void onOpen(next.bookingId)}
              data-testid="pos-booking-next"
              title={s.blocked ? BLOCKED[next.blockedReason!] : 'افتح الفاتورة جاهزة'}
              className={cn(
                'mb-2 flex w-full flex-col gap-2 rounded-2xl border bg-primary-soft/90 p-3 text-right transition-shadow hover:shadow-md',
                'focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed',
                s.active ? 'border-primary ring-2 ring-primary/25' : 'border-primary/25',
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-bold text-primary">
                  <Sparkles className="h-3.5 w-3.5" /> {next.timing === 'ready' ? 'الجاي دلوقتي' : 'أقرب حجز جاي'}
                </span>
                <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-bold', next.minutesFromNow < -45 ? 'bg-warning-soft text-warning' : 'bg-primary text-primary-foreground')}>
                  {queueTimeLabel(next.minutesFromNow)}
                </span>
              </span>
              <span className="flex items-center gap-3">
                <span className="text-2xl font-bold leading-none tabular-nums text-foreground" dir="ltr">{next.startTime}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-bold text-foreground">{next.clientName}</span>
                  <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                    <Scissors className="h-3 w-3 shrink-0" /> {next.empName} · {next.services.slice(0, 2).join(' + ')}{extra > 0 ? ` +${extra}` : ''}
                  </span>
                </span>
              </span>
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex flex-wrap items-center gap-1">
                  <span className="text-sm font-bold tabular-nums text-foreground">{money(next.bookedTotal)}</span>
                  {next.heldVoucherCount > 0 ? (
                    <span className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-success-soft px-1.5 py-0.5 text-[11px] font-bold text-success">
                      <Ticket className="h-3 w-3 shrink-0" /> {next.heldVoucherLabel ?? 'قسيمة CUT CLUB'}
                    </span>
                  ) : null}
                  {next.hasReferralCode ? (
                    <span className="inline-flex items-center gap-1 rounded-md bg-info-soft px-1.5 py-0.5 text-[11px] font-bold text-info">
                      <Link2 className="h-3 w-3" /> كود دعوة
                    </span>
                  ) : null}
                </span>
                <StatusText item={next} s={s} strong />
              </span>
            </button>
          );
        })() : null}
        {restReady.length > 0 ? <ul className="flex flex-col gap-1.5">{restReady.map(row)}</ul> : null}
        {restComing.length > 0 ? (
          <>
            <p className="px-1 pb-1 pt-3 text-xs font-bold text-muted-foreground">جاية في الأربع ساعات الجاية</p>
            <ul className="flex flex-col gap-1.5">{restComing.map(row)}</ul>
          </>
        ) : null}
      </div>
    </div>
  );
}
