/**
 * Pure helpers for the POS bookings queue (owner request 2026-12-26: a booked
 * appointment becomes a ready invoice at the POS in one tap). No I/O here.
 */
import { normalizeHandoffServices, type HandoffServiceLine } from '@/lib/booking/cashierHandoffShared';

/** Booking statuses that can still become a sale at the POS. */
export const QUEUE_OPEN_STATUSES = ['pending', 'confirmed', 'arrived', 'queued', 'in_service'] as const;

/** How far back and ahead of now the queue looks, in minutes. */
export const QUEUE_LOOKBACK_MINUTES = 6 * 60;
export const QUEUE_LOOKAHEAD_MINUTES = 4 * 60;
/** A booking is "ready to charge" from this many minutes before its start. */
export const QUEUE_READY_LEAD_MINUTES = 15;

export function posBookingQueueEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.POS_BOOKING_QUEUE_ENABLED === 'true';
}

/** Door-bell sound at the POS when a new booking reaches the queue. On unless set to "false". */
export function posBookingAlertSoundEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.POS_BOOKING_ALERT_SOUND_ENABLED !== 'false';
}

/**
 * Which bookings in this refresh are new since the POS opened: a higher BookingID than any seen
 * before (IDs only grow). The first load only sets the mark, so opening the POS never rings.
 */
export function newBookingIds(items: readonly { bookingId: number }[], seenMax: number | null): { fresh: number[]; nextMax: number | null } {
  const max = items.reduce<number | null>((m, i) => (m === null || i.bookingId > m ? i.bookingId : m), null);
  if (seenMax === null) return { fresh: [], nextMax: max };
  const fresh = items.filter((i) => i.bookingId > seenMax).map((i) => i.bookingId);
  return { fresh, nextMax: max === null ? seenMax : Math.max(seenMax, max) };
}

export type QueueTiming = 'ready' | 'upcoming';

export type PosBookingQueueItem = {
  bookingId: number;
  /** YYYY-MM-DD, salon wall-clock date. */
  date: string;
  startTime: string;
  endTime: string;
  /** Minutes from now to the booked start (negative = already started). */
  minutesFromNow: number;
  timing: QueueTiming;
  status: string;
  clientId: number | null;
  clientName: string;
  empId: number | null;
  empName: string;
  services: string[];
  serviceCount: number;
  /** Booked list price total (before any discount), EGP. */
  bookedTotal: number;
  heldVoucherCount: number;
  /** Name of the CUT CLUB voucher the booking holds, when it holds one. */
  heldVoucherLabel: string | null;
  /** Booking came from an invite link and the customer record carries a referral code. */
  hasReferralCode: boolean;
  handoffId: number | null;
  lockedByOther: boolean;
  /** Why it can't open in one tap (null = it can). */
  blockedReason: 'no_client' | 'no_barber' | 'no_services' | 'pending_transfer' | 'package' | null;
};

/** Salon wall clock (Africa/Cairo) as minutes since the Unix epoch, treating local time as UTC. */
export function cairoWallClockMinutes(now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return Math.floor(Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute')) / 60_000);
}

/** YYYY-MM-DD of the salon wall clock, shifted by whole days. */
export function cairoDateIso(now: Date = new Date(), dayOffset = 0): string {
  const minutes = cairoWallClockMinutes(now) + dayOffset * 24 * 60;
  return new Date(minutes * 60_000).toISOString().slice(0, 10);
}

/** mssql returns DATE as UTC midnight and TIME as 1970-01-01 UTC; both read as wall clock. */
export function sqlDateIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const m = String(value ?? '').match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

export function sqlTimeHHMM(value: unknown): string {
  if (value == null) return '';
  if (value instanceof Date) {
    return `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`;
  }
  const m = String(value).match(/(\d{1,2}):(\d{2})/);
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : '';
}

/** Wall-clock minutes since epoch for a booking's date + HH:MM, or null if unreadable. */
export function bookingStartMinutes(dateIso: string, hhmm: string): number | null {
  const d = dateIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const t = hhmm.match(/^(\d{2}):(\d{2})$/);
  if (!d || !t) return null;
  return Math.floor(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2])) / 60_000);
}

/** Booking notes that mark a package booking; the POS charges those from its packages section. */
export function isPackageBookingNote(notes: string | null | undefined): boolean {
  const n = String(notes ?? '');
  return n.includes('[groomPackage]') || /(^|[;\s\[])packageId=\d+/.test(n);
}

export function isQueueOpenStatus(status: string | null | undefined): boolean {
  const s = String(status ?? '').toLowerCase().trim();
  return (QUEUE_OPEN_STATUSES as readonly string[]).includes(s || 'pending');
}

/**
 * Inside the window, ready ones first (the one that started most recently on
 * top, then older ones), then upcoming ones soonest first.
 */
export function sortQueue<T extends { minutesFromNow: number; timing: QueueTiming; bookingId: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.timing !== b.timing) return a.timing === 'ready' ? -1 : 1;
    if (a.timing === 'ready') return b.minutesFromNow - a.minutesFromNow || a.bookingId - b.bookingId;
    return a.minutesFromNow - b.minutesFromNow || a.bookingId - b.bookingId;
  });
}

export function queueTiming(minutesFromNow: number): QueueTiming {
  return minutesFromNow <= QUEUE_READY_LEAD_MINUTES ? 'ready' : 'upcoming';
}

export function inQueueWindow(minutesFromNow: number): boolean {
  return minutesFromNow >= -QUEUE_LOOKBACK_MINUTES && minutesFromNow <= QUEUE_LOOKAHEAD_MINUTES;
}

export type ReservedServiceRow = { ProID: number | null; Qty: number | null };

/**
 * Every booked service, as handoff lines. Returns null when a booked quantity
 * is not a whole number (the cashier then opens it by hand).
 */
export function handoffServicesFromBooking(rows: ReservedServiceRow[]): HandoffServiceLine[] | null {
  const lines: Array<{ proId: number; qty: number; source: 'booked' }> = [];
  for (const row of rows) {
    const proId = Number(row.ProID);
    if (!Number.isSafeInteger(proId) || proId <= 0) continue;
    const qty = Number(row.Qty ?? 1);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    if (!Number.isInteger(qty)) return null;
    lines.push({ proId, qty, source: 'booked' });
  }
  return normalizeHandoffServices(lines);
}

export type LastPaymentRow = { PaymentMethodID: number | null; GrandTotal: number | null };

/** The payment method of the customer's most recent paid visit (rows newest first). */
export function preferredPaymentMethod(rows: LastPaymentRow[]): number | null {
  for (const row of rows) {
    const id = Number(row.PaymentMethodID);
    if (Number(row.GrandTotal) > 0 && Number.isSafeInteger(id) && id > 0) return id;
  }
  return null;
}
