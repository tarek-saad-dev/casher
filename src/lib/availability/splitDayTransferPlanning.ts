/**
 * Split-day transfer planning (booking side).
 *
 * The legacy transfer rules in `temporaryTransferWindow` decide presence from the
 * wall clock ("is the transfer happening right now?"). That is right for the
 * attendance boards, but wrong for booking a future slot: a transfer saved for
 * next Thursday 17:00–00:00 never opened the destination until Thursday 17:00,
 * and once it started the source branch lost the whole day, including the hours
 * the barber still works there.
 *
 * When SPLIT_DAY_TRANSFER_PLANNING_ENABLED=true, booking availability is planned
 * from the transfer's own times instead of the clock:
 * - destination: bookable inside the transfer window, from the moment it is saved;
 * - source: keeps its weekly hours, minus the transfer window and a travel buffer
 *   before leaving and after coming back;
 * - an all-day transfer (no StartTime) still removes the source for the whole day.
 *
 * Pure helpers only (no DB). Attendance / POS presence keep the clock rules.
 */

import type { DayPlanWindow } from '@/lib/availability/resolveEmployeeDayPlan';
import { windowFromMs } from '@/lib/availability/applyDailyAdjustments';
import { salonDateTimeToMs } from '@/lib/publicBookingHelpers';
import { TRANSFER_TRAVEL_BUFFER_MINUTES } from '@/lib/availability/transferTravelBuffer';

export type TransferTimeRange = {
  start: string | null;
  end: string | null;
};

type Env = Record<string, string | undefined>;

export function splitDayTransferPlanningEnabled(env: Env = process.env): boolean {
  return env.SPLIT_DAY_TRANSFER_PLANNING_ENABLED === 'true';
}

/** Minutes kept free at the source branch before leaving and after coming back. */
export function splitDayTravelBufferMinutes(env: Env = process.env): number {
  const raw = env.SPLIT_DAY_TRAVEL_BUFFER_MINUTES;
  if (raw == null || raw.trim() === '') return TRANSFER_TRAVEL_BUFFER_MINUTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 240) return TRANSFER_TRAVEL_BUFFER_MINUTES;
  return Math.round(n);
}

function hm(t: string): number {
  const [h, m] = t.slice(0, 5).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function nextDate(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Absolute bounds of a transfer window on its business date.
 * End at or before start means the window runs past midnight.
 * Missing end means "until the end of the operating day" (open-ended).
 */
export function transferRangeToMs(args: {
  businessDate: string;
  range: TransferTimeRange;
  timezone: string;
}): { startMs: number; endMs: number } | null {
  const { businessDate, range, timezone } = args;
  if (!range.start) return null;
  const startMs = salonDateTimeToMs(businessDate, range.start.slice(0, 5), timezone);
  if (!range.end) return { startMs, endMs: Number.POSITIVE_INFINITY };
  const overnight = hm(range.end) <= hm(range.start);
  const endMs = overnight
    ? salonDateTimeToMs(nextDate(businessDate), range.end.slice(0, 5), timezone)
    : salonDateTimeToMs(businessDate, range.end.slice(0, 5), timezone);
  return { startMs, endMs };
}

/** Destination windows contributed by transfers into the branch. */
export function transferInWindowsToDayPlan(args: {
  businessDate: string;
  ranges: TransferTimeRange[];
  timezone: string;
}): DayPlanWindow[] {
  const out: DayPlanWindow[] = [];
  for (const range of args.ranges) {
    if (!range.start || !range.end) continue;
    const bounds = transferRangeToMs({ ...args, range });
    if (!bounds) continue;
    const w = windowFromMs(args.businessDate, bounds.startMs, bounds.endMs, args.timezone);
    if (w) out.push(w);
  }
  return out;
}

/**
 * Remove the time spent at another branch (plus travel buffer) from the source
 * branch's windows. Returns the remaining windows, ordered.
 */
export function carveTransferAwayRanges(args: {
  windows: DayPlanWindow[];
  ranges: TransferTimeRange[];
  businessDate: string;
  timezone: string;
  bufferMinutes: number;
}): { windows: DayPlanWindow[]; carved: boolean } {
  const buf = Math.max(0, args.bufferMinutes) * 60_000;
  const cuts: Array<{ startMs: number; endMs: number }> = [];
  for (const range of args.ranges) {
    const bounds = transferRangeToMs({
      businessDate: args.businessDate,
      range,
      timezone: args.timezone,
    });
    if (!bounds) continue;
    cuts.push({ startMs: bounds.startMs - buf, endMs: bounds.endMs + buf });
  }
  if (!cuts.length) return { windows: args.windows, carved: false };

  let pieces = args.windows.map((w) => ({ startMs: w.startMs, endMs: w.endMs }));
  let carved = false;
  for (const cut of cuts) {
    const next: Array<{ startMs: number; endMs: number }> = [];
    for (const p of pieces) {
      if (cut.endMs <= p.startMs || cut.startMs >= p.endMs) {
        next.push(p);
        continue;
      }
      carved = true;
      if (cut.startMs > p.startMs) next.push({ startMs: p.startMs, endMs: cut.startMs });
      if (cut.endMs < p.endMs) next.push({ startMs: cut.endMs, endMs: p.endMs });
    }
    pieces = next;
  }

  const windows = pieces
    .filter((p) => p.endMs > p.startMs)
    .sort((a, b) => a.startMs - b.startMs)
    .map((p) => windowFromMs(args.businessDate, p.startMs, p.endMs, args.timezone))
    .filter((w): w is DayPlanWindow => !!w);
  return { windows, carved };
}

/**
 * Booking roster: is a transfer-in row enough to list the barber at the
 * destination for this date? With planning on, yes for any active row (the
 * day plan limits the hours). With planning off, the clock rule decides.
 */
export function isTransferInBookableForPlanning(args: {
  clockDestinationActive: boolean;
  env?: Env;
}): boolean {
  if (splitDayTransferPlanningEnabled(args.env)) return true;
  return args.clockDestinationActive;
}

/**
 * Booking roster: does a transfer-out remove the barber from the source branch
 * for the whole date? With planning on, only an all-day transfer does; a timed
 * transfer keeps the source and the day plan removes just those hours.
 */
export function isTransferOutRemovingSourceForPlanning(args: {
  range: TransferTimeRange;
  clockSourceInactive: boolean;
  env?: Env;
}): boolean {
  if (splitDayTransferPlanningEnabled(args.env)) return !args.range.start;
  return args.clockSourceInactive;
}
