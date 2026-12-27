/**
 * Branch hours for one date: closed for the day, or open later / close earlier.
 *
 * Stored in TblBranchExceptionalHours. The Booking V2 projection already applies
 * it; with BRANCH_DAY_HOURS_ENABLED=true the legacy day plan (the authoritative
 * booking path) applies it too, after every other layer, so no barber window can
 * reach outside the branch's hours that day. Pure helpers only.
 */
import type { DayPlanWindow } from '@/lib/availability/resolveEmployeeDayPlan';
import { windowFromMs } from '@/lib/availability/applyDailyAdjustments';
import { salonDateTimeToMs } from '@/lib/publicBookingHelpers';

export type BranchDayHours = {
  isClosed: boolean;
  openTime: string | null;
  closeTime: string | null;
  endDayOffset: 0 | 1;
};

type Env = Record<string, string | undefined>;

export function branchDayHoursEnabled(env: Env = process.env): boolean {
  return env.BRANCH_DAY_HOURS_ENABLED === 'true';
}

function nextDate(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Clip windows to the branch's hours for the date. Closed → no windows. */
export function applyBranchDayHours(args: {
  windows: DayPlanWindow[];
  hours: BranchDayHours | null | undefined;
  businessDate: string;
  timezone: string;
}): { windows: DayPlanWindow[]; closed: boolean; clipped: boolean } {
  const { hours } = args;
  if (!hours) return { windows: args.windows, closed: false, clipped: false };
  if (hours.isClosed) return { windows: [], closed: true, clipped: args.windows.length > 0 };
  if (!hours.openTime || !hours.closeTime) {
    return { windows: args.windows, closed: false, clipped: false };
  }
  const openMs = salonDateTimeToMs(args.businessDate, hours.openTime, args.timezone);
  const overnight =
    hours.endDayOffset === 1 || hours.closeTime.slice(0, 5) <= hours.openTime.slice(0, 5);
  const closeMs = salonDateTimeToMs(
    overnight ? nextDate(args.businessDate) : args.businessDate,
    hours.closeTime,
    args.timezone,
  );
  let clipped = false;
  const windows: DayPlanWindow[] = [];
  for (const w of args.windows) {
    const s = Math.max(w.startMs, openMs);
    const e = Math.min(w.endMs, closeMs);
    if (s !== w.startMs || e !== w.endMs) clipped = true;
    if (e <= s) continue;
    const nw = windowFromMs(args.businessDate, s, e, args.timezone);
    if (nw) windows.push(nw);
  }
  return { windows, closed: false, clipped };
}
