/**
 * Appointments screen — commands in the words of the shop floor, mapped onto
 * the existing storage, and previewed with the same day-plan engine that
 * booking and the queue use.
 *
 * Pure module (no DB). The service in appointmentCommandService.ts loads the
 * inputs and occupancy, and writes through the existing services.
 *
 * Every day-level change becomes ONE canonical daily adjustment
 * (TblEmpDailyAdjustment). Legacy overrides are never written from here.
 */
import type {
  DailyAdjustmentType,
  DailyAdjustmentWindowInput,
  EmployeeDailyAdjustment,
} from '@/lib/availability/dailyAdjustments';
import { materializeAdjustmentWindow } from '@/lib/availability/dailyAdjustments';
import {
  buildEmployeeDayPlanFromInputs,
  type DayPlanWindow,
  type EmployeeDayPlan,
  type EmployeeDayPlanBatchInputs,
} from '@/lib/availability/resolveEmployeeDayPlan';
import type { BranchDayHours } from '@/lib/availability/branchDayHours';
import type { WorkingWindowRow } from '@/lib/availability/loadWorkingWindowsBatch';
import { salonDateTimeToMs } from '@/lib/publicBookingHelpers';

export type OutReason = 'absence' | 'sick' | 'leave';

export type AppointmentCommand =
  /** «مش جاي»: the barber is not coming on this date. */
  | { kind: 'mark_out'; empId: number; date: string; reason: OutReason; note?: string }
  /** «جاي يوم إجازته / زوّد ساعات»: add working time on top of the day. */
  | { kind: 'extra_work'; empId: number; date: string; windows: DailyAdjustmentWindowInput[]; useOwnHours?: boolean; note?: string }
  /** «غيّر ساعات اليوم ده»: the day's hours from scratch. */
  | { kind: 'set_day_hours'; empId: number; date: string; windows: DailyAdjustmentWindowInput[]; note?: string }
  /** «هيتأخر»: starts later than planned. */
  | { kind: 'late_start'; empId: number; date: string; start: string; note?: string }
  /** «هيمشي بدري»: leaves earlier than planned. */
  | { kind: 'early_leave'; empId: number; date: string; end: string; endDayOffset?: 0 | 1; note?: string }
  /** «بريك / اقفل فترة»: one or more closed periods inside the day. */
  | { kind: 'block_time'; empId: number; date: string; windows: DailyAdjustmentWindowInput[]; note?: string }
  /** «آخر يوم ليه»: the barber leaves; no bookings after this date at any branch. */
  | { kind: 'last_day'; empId: number; date: string; note?: string }
  /**
   * «يومه بين الفرعين»: works here from home.start to home.end, and at toBranchId
   * from away.start to away.end inside or after it (one trip, there and back).
   * Times before 04:00 belong to the night after the business date.
   */
  | {
      kind: 'split_day';
      empId: number;
      date: string;
      toBranchId: number;
      home: { start: string; end: string };
      away: { start: string; end: string };
      note?: string;
    }
  /** «الفرع»: closed for the date, or different hours for the date. */
  | {
      kind: 'branch_day';
      date: string;
      closed: boolean;
      open?: string | null;
      close?: string | null;
      endDayOffset?: 0 | 1;
      note?: string;
    };

export type EmployeeCommand = Exclude<AppointmentCommand, { kind: 'branch_day' } | { kind: 'last_day' } | { kind: 'split_day' }>;
export type SplitDayCommand = Extract<AppointmentCommand, { kind: 'split_day' }>;

export const OUT_REASON_CODE: Record<OutReason, string> = {
  absence: 'OUT_ABSENCE',
  sick: 'OUT_SICK',
  leave: 'OUT_LEAVE',
};

export const COMMAND_LABEL_AR: Record<AppointmentCommand['kind'], string> = {
  mark_out: 'مش جاي',
  extra_work: 'جاي يوم إجازته / زيادة ساعات',
  set_day_hours: 'ساعات اليوم',
  late_start: 'هيتأخر',
  early_leave: 'هيمشي بدري',
  block_time: 'بريك / فترة مقفولة',
  branch_day: 'ساعات الفرع',
  last_day: 'آخر يوم ليه',
  split_day: 'يومه بين الفرعين',
};

export class AppointmentCommandError extends Error {
  constructor(
    readonly code:
      | 'INVALID_COMMAND'
      | 'INVALID_DATE'
      | 'INVALID_WINDOW'
      | 'NOTHING_LEFT_TO_WORK'
      | 'NOT_WORKING_THAT_DAY'
      | 'PAST_DATE'
      | 'BRANCH_DAY_HOURS_UNAVAILABLE'
      | 'EMPLOYEE_NOT_ASSIGNED'
      | 'TRANSFER_BLOCKED'
      | 'FORBIDDEN'
      | 'CHANGED_SINCE_PREVIEW',
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isDate(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    DATE_RE.test(v) &&
    new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v
  );
}

function windowsInput(v: unknown): DailyAdjustmentWindowInput[] | null {
  if (!Array.isArray(v) || !v.length || v.length > 6) return null;
  const out: DailyAdjustmentWindowInput[] = [];
  for (const w of v) {
    if (!w || typeof w !== 'object') return null;
    const r = w as Record<string, unknown>;
    if (typeof r.start !== 'string' || typeof r.end !== 'string') return null;
    if (!HHMM_RE.test(r.start) || !HHMM_RE.test(r.end)) return null;
    const off = r.endDayOffset;
    if (off != null && off !== 0 && off !== 1) return null;
    out.push({ start: r.start, end: r.end, ...(off === 0 || off === 1 ? { endDayOffset: off } : {}) });
  }
  return out;
}

function note(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : undefined;
}

/** Parse an untrusted request body into a command, or throw. */
export function parseAppointmentCommand(raw: unknown): AppointmentCommand {
  if (!raw || typeof raw !== 'object') {
    throw new AppointmentCommandError('INVALID_COMMAND', 'الأمر غير صالح');
  }
  const r = raw as Record<string, unknown>;
  if (!isDate(r.date)) throw new AppointmentCommandError('INVALID_DATE', 'التاريخ غير صالح');
  const date = r.date;

  if (r.kind === 'branch_day') {
    const closed = r.closed === true;
    if (!closed) {
      if (typeof r.open !== 'string' || !HHMM_RE.test(r.open) || typeof r.close !== 'string' || !HHMM_RE.test(r.close) || r.open === r.close) {
        throw new AppointmentCommandError('INVALID_WINDOW', 'ساعات الفرع غير صالحة');
      }
    }
    const off = r.endDayOffset === 1 ? 1 : r.endDayOffset === 0 ? 0 : undefined;
    return {
      kind: 'branch_day',
      date,
      closed,
      open: closed ? null : (r.open as string),
      close: closed ? null : (r.close as string),
      ...(off != null ? { endDayOffset: off } : {}),
      note: note(r.note),
    };
  }

  const empId = Number(r.empId);
  if (!Number.isInteger(empId) || empId <= 0) {
    throw new AppointmentCommandError('INVALID_COMMAND', 'الموظف غير صالح');
  }

  switch (r.kind) {
    case 'split_day': {
      const toBranchId = Number(r.toBranchId);
      if (!Number.isInteger(toBranchId) || toBranchId <= 0) {
        throw new AppointmentCommandError('INVALID_COMMAND', 'اختار الفرع التاني');
      }
      const pair = (v: unknown) => {
        const o = (v ?? {}) as Record<string, unknown>;
        if (typeof o.start !== 'string' || typeof o.end !== 'string' || !HHMM_RE.test(o.start) || !HHMM_RE.test(o.end) || o.start === o.end) {
          throw new AppointmentCommandError('INVALID_WINDOW', 'الأوقات غير صالحة');
        }
        return { start: o.start, end: o.end };
      };
      return { kind: 'split_day', empId, date, toBranchId, home: pair(r.home), away: pair(r.away), note: note(r.note) };
    }
    case 'last_day':
      return { kind: 'last_day', empId, date, note: note(r.note) };
    case 'mark_out': {
      const reason = r.reason;
      if (reason !== 'absence' && reason !== 'sick' && reason !== 'leave') {
        throw new AppointmentCommandError('INVALID_COMMAND', 'اختر السبب');
      }
      return { kind: 'mark_out', empId, date, reason, note: note(r.note) };
    }
    case 'extra_work':
      // «جاي يوم إجازته» with no hours typed: the barber's own saved hours, filled in server side.
      if (r.useOwnHours === true && r.windows == null) {
        return { kind: 'extra_work', empId, date, windows: [], useOwnHours: true, note: note(r.note) };
      }
    // falls through
    case 'set_day_hours':
    case 'block_time': {
      const windows = windowsInput(r.windows);
      if (!windows) throw new AppointmentCommandError('INVALID_WINDOW', 'الوقت غير صالح');
      return { kind: r.kind as 'extra_work' | 'set_day_hours' | 'block_time', empId, date, windows, note: note(r.note) };
    }
    case 'late_start': {
      if (typeof r.start !== 'string' || !HHMM_RE.test(r.start)) {
        throw new AppointmentCommandError('INVALID_WINDOW', 'وقت البداية غير صالح');
      }
      return { kind: 'late_start', empId, date, start: r.start, note: note(r.note) };
    }
    case 'early_leave': {
      if (typeof r.end !== 'string' || !HHMM_RE.test(r.end)) {
        throw new AppointmentCommandError('INVALID_WINDOW', 'وقت المغادرة غير صالح');
      }
      const off = r.endDayOffset === 1 ? 1 : r.endDayOffset === 0 ? 0 : undefined;
      return { kind: 'early_leave', empId, date, end: r.end, ...(off != null ? { endDayOffset: off } : {}), note: note(r.note) };
    }
    default:
      throw new AppointmentCommandError('INVALID_COMMAND', 'الأمر غير معروف');
  }
}

function nextDate(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function hhmmAt(ms: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms));
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${h === '24' ? '00' : h}:${m}`;
}

function toWindowInputs(
  businessDate: string,
  pieces: Array<{ startMs: number; endMs: number }>,
  timezone: string,
): DailyAdjustmentWindowInput[] {
  const nextDayStart = salonDateTimeToMs(nextDate(businessDate), '00:00', timezone);
  return pieces
    .filter((p) => p.endMs > p.startMs)
    .map((p) => ({
      start: hhmmAt(p.startMs, timezone),
      end: hhmmAt(p.endMs, timezone),
      endDayOffset: (p.endMs >= nextDayStart ? 1 : 0) as 0 | 1,
    }));
}

/**
 * Pick the absolute moment for a clock time on a working day: a time earlier
 * than the day's first window start belongs to the night after midnight.
 */
function momentOnWorkingDay(args: {
  businessDate: string;
  hhmm: string;
  dayOffset?: 0 | 1;
  firstStartMs: number;
  timezone: string;
}): number {
  const sameDay = salonDateTimeToMs(args.businessDate, args.hhmm, args.timezone);
  const offset = args.dayOffset ?? (sameDay < args.firstStartMs ? 1 : 0);
  return offset === 1
    ? salonDateTimeToMs(nextDate(args.businessDate), args.hhmm, args.timezone)
    : sameDay;
}

export type PlannedAdjustment = {
  adjustmentType: DailyAdjustmentType;
  windows: DailyAdjustmentWindowInput[];
  reasonCode: string;
  reasonText: string | null;
};

/** The one daily adjustment that carries out an employee command. */
export function planAdjustmentForCommand(
  cmd: EmployeeCommand,
  before: EmployeeDayPlan,
  timezone: string,
): PlannedAdjustment {
  const reasonText = cmd.note ?? null;
  switch (cmd.kind) {
    case 'mark_out':
      return { adjustmentType: 'CLOSE_DAY', windows: [], reasonCode: OUT_REASON_CODE[cmd.reason], reasonText };
    case 'extra_work':
      return { adjustmentType: 'ADD_WINDOW', windows: cmd.windows, reasonCode: 'EXTRA_WORK', reasonText };
    case 'set_day_hours':
      return { adjustmentType: 'REPLACE_WINDOWS', windows: cmd.windows, reasonCode: 'DAY_HOURS', reasonText };
    case 'block_time':
      return { adjustmentType: 'BLOCK_WINDOW', windows: cmd.windows, reasonCode: 'BREAK', reasonText };
    case 'late_start':
    case 'early_leave': {
      const windows = before.effectiveWindows;
      if (!before.isWorking || !windows.length) {
        throw new AppointmentCommandError('NOT_WORKING_THAT_DAY', 'مش شغال اليوم ده أصلًا');
      }
      const firstStartMs = Math.min(...windows.map((w) => w.startMs));
      const cut = momentOnWorkingDay({
        businessDate: before.businessDate,
        hhmm: cmd.kind === 'late_start' ? cmd.start : cmd.end,
        dayOffset: cmd.kind === 'early_leave' ? cmd.endDayOffset : 0,
        firstStartMs,
        timezone,
      });
      const pieces = windows
        .map((w) =>
          cmd.kind === 'late_start'
            ? { startMs: Math.max(w.startMs, cut), endMs: w.endMs }
            : { startMs: w.startMs, endMs: Math.min(w.endMs, cut) },
        )
        .filter((p) => p.endMs > p.startMs);
      if (!pieces.length) {
        throw new AppointmentCommandError('NOTHING_LEFT_TO_WORK', 'مفيش وقت شغل باقي، استخدم «مش جاي»');
      }
      return {
        adjustmentType: 'REPLACE_WINDOWS',
        windows: toWindowInputs(before.businessDate, pieces, timezone),
        reasonCode: cmd.kind === 'late_start' ? 'LATE_START' : 'EARLY_LEAVE',
        reasonText,
      };
    }
  }
}

/** Simulate the day plan after an extra adjustment and/or branch hours, with the real builder. */
export function simulateDayPlan(args: {
  inputs: EmployeeDayPlanBatchInputs;
  empId: number;
  branchId: number;
  businessDate: string;
  adjustment?: PlannedAdjustment | null;
  /** More planned adjustments, applied after `adjustment` in this order. */
  moreAdjustments?: PlannedAdjustment[];
  /** Change this barber's schedule row for the day (a transfer not saved yet). */
  patchWindowsRow?: (row: WorkingWindowRow | undefined) => WorkingWindowRow | undefined;
  branchDayHours?: BranchDayHours | null;
  nowIso?: string;
}): EmployeeDayPlan {
  const { inputs, empId, branchId, businessDate } = args;
  let dailyAdjustmentsMap = inputs.dailyAdjustmentsMap;
  const planned = [...(args.adjustment ? [args.adjustment] : []), ...(args.moreAdjustments ?? [])];
  if (planned.length) {
    const synthetic: EmployeeDailyAdjustment[] = planned.map((adj, i) => ({
      adjustmentId: Number.MAX_SAFE_INTEGER - (planned.length - 1 - i),
      branchId,
      employeeId: empId,
      businessDate,
      adjustmentType: adj.adjustmentType,
      reasonCode: adj.reasonCode,
      reasonText: adj.reasonText,
      source: 'operations',
      windows: adj.windows.map((w) => {
        const m = materializeAdjustmentWindow(businessDate, w, inputs.timezone);
        if (!m) throw new AppointmentCommandError('INVALID_WINDOW', 'الوقت غير صالح');
        return m;
      }),
      createdBy: null,
      createdAt: args.nowIso ?? new Date().toISOString(),
      version: 1,
    }));
    dailyAdjustmentsMap = new Map(inputs.dailyAdjustmentsMap);
    dailyAdjustmentsMap.set(empId, [...(inputs.dailyAdjustmentsMap.get(empId) ?? []), ...synthetic]);
  }
  let windowsMap = inputs.windowsMap;
  if (args.patchWindowsRow) {
    windowsMap = new Map(inputs.windowsMap);
    const row = args.patchWindowsRow(inputs.windowsMap.get(empId));
    if (row) windowsMap.set(empId, row);
    else windowsMap.delete(empId);
  }
  return buildEmployeeDayPlanFromInputs({
    empId,
    branchId,
    businessDate,
    inputs: {
      ...inputs,
      windowsMap,
      dailyAdjustmentsMap,
      ...(args.branchDayHours !== undefined ? { branchDayHours: args.branchDayHours } : {}),
    },
  });
}

export type OccupiedInterval = {
  kind: 'booking' | 'hold' | 'queue';
  id: number;
  code: string | null;
  empId: number;
  startMs: number;
  endMs: number;
  customerName: string | null;
  inService?: boolean;
};

/** Free time the plan offers: working windows minus blocked intervals. */
export function bookableRanges(plan: EmployeeDayPlan): Array<{ startMs: number; endMs: number }> {
  if (!plan.isWorking) return [];
  let pieces = plan.effectiveWindows.map((w: DayPlanWindow) => ({ startMs: w.startMs, endMs: w.endMs }));
  for (const b of plan.effSched?.blockedIntervals ?? []) {
    const next: Array<{ startMs: number; endMs: number }> = [];
    for (const p of pieces) {
      if (b.endMs <= p.startMs || b.startMs >= p.endMs) {
        next.push(p);
        continue;
      }
      if (b.startMs > p.startMs) next.push({ startMs: p.startMs, endMs: b.startMs });
      if (b.endMs < p.endMs) next.push({ startMs: b.endMs, endMs: p.endMs });
    }
    pieces = next;
  }
  return pieces;
}

/** Occupancy no longer fully inside the plan's free time. */
export function findAffectedOccupancy(
  after: EmployeeDayPlan,
  occupied: OccupiedInterval[],
): OccupiedInterval[] {
  const ranges = bookableRanges(after);
  return occupied.filter(
    (o) => !ranges.some((r) => o.startMs >= r.startMs && o.endMs <= r.endMs),
  );
}

/** Short Arabic summary of a plan for the review screen. */
export function describePlanWindows(plan: EmployeeDayPlan): string[] {
  return bookableRanges(plan).length
    ? plan.effectiveWindows.map((w) => `${w.start}–${w.end}${w.endDayOffset ? ' (+1)' : ''}`)
    : [];
}

/** Cashiers change today only, barber by barber; everything else is the manager's. */
export function canRunAppointmentCommand(
  cmd: AppointmentCommand,
  manager: boolean,
  today: string,
): boolean {
  if (manager) return true;
  if (cmd.kind === 'branch_day' || cmd.kind === 'last_day') return false;
  return cmd.date === today;
}

/** A clock time on the operating day: before 04:00 is the night after. */
export function operatingDayMs(businessDate: string, hhmm: string, timezone: string): number {
  const [h] = hhmm.split(':').map(Number);
  return salonDateTimeToMs(h < 4 ? nextDate(businessDate) : businessDate, hhmm, timezone);
}

/**
 * «يومه بين الفرعين»: what the home branch writes for the day.
 * - span: the day's hours at home, from the first start to the last end;
 * - trip: the time away plus the travel buffer each way, closed at home.
 * The booking engine also cuts a timed transfer out of the home hours, but only
 * on a day the weekly schedule says he works there; the closed trip keeps a day
 * off (opened by the span) from selling the hours he is away.
 * A daily-adjustment window must start on the business date (from 04:00), so
 * the home day may not start after midnight.
 */
export function splitDayPlan(args: {
  businessDate: string;
  home: { start: string; end: string };
  away: { start: string; end: string };
  bufferMinutes: number;
  timezone: string;
}): {
  span: DailyAdjustmentWindowInput;
  trip: DailyAdjustmentWindowInput;
  awayMs: { startMs: number; endMs: number };
  homeMs: { startMs: number; endMs: number };
} {
  const { businessDate, timezone } = args;
  const dayStart = salonDateTimeToMs(businessDate, '04:00', timezone);
  const nextStart = salonDateTimeToMs(nextDate(businessDate), '04:00', timezone);
  const hs = operatingDayMs(businessDate, args.home.start, timezone);
  const he = operatingDayMs(businessDate, args.home.end, timezone);
  const as = operatingDayMs(businessDate, args.away.start, timezone);
  const ae = operatingDayMs(businessDate, args.away.end, timezone);
  if (hs >= salonDateTimeToMs(nextDate(businessDate), '00:00', timezone)) {
    throw new AppointmentCommandError('INVALID_WINDOW', 'يومه في الفرع الأساسي لازم يبدأ قبل نص الليل');
  }
  if (he <= hs) throw new AppointmentCommandError('INVALID_WINDOW', 'في الفرع الأساسي: النهاية لازم تبقى بعد البداية');
  if (ae <= as) throw new AppointmentCommandError('INVALID_WINDOW', 'في الفرع التاني: النهاية لازم تبقى بعد البداية');
  if (as <= hs) throw new AppointmentCommandError('INVALID_WINDOW', 'الفرع التاني لازم يبدأ بعد ما يبدأ في الفرع الأساسي');
  if (ae > nextStart || he > nextStart || hs < dayStart) {
    throw new AppointmentCommandError('INVALID_WINDOW', 'الأوقات لازم تبقى جوه يوم الشغل (لحد 4 الصبح)');
  }
  const buf = Math.max(0, args.bufferMinutes) * 60_000;
  const tripStart = Math.max(hs, as - buf);
  const tripEnd = Math.min(Math.max(he, ae), ae + buf);
  if (tripStart >= salonDateTimeToMs(nextDate(businessDate), '00:00', timezone)) {
    throw new AppointmentCommandError('INVALID_WINDOW', 'الفرع التاني لازم يبدأ قبل نص الليل');
  }
  const leftBefore = tripStart - hs;
  const leftAfter = he - tripEnd;
  if (leftBefore <= 0 && leftAfter <= 0) {
    throw new AppointmentCommandError('NOTHING_LEFT_TO_WORK', 'مفيش وقت فاضل في الفرع الأساسي. لو هيقضي اليوم كله هناك استخدم «انقل».');
  }
  const [span] = toWindowInputs(businessDate, [{ startMs: hs, endMs: Math.max(he, tripEnd) }], timezone);
  const [trip] = toWindowInputs(businessDate, [{ startMs: tripStart, endMs: tripEnd }], timezone);
  return { span, trip, awayMs: { startMs: as, endMs: ae }, homeMs: { startMs: hs, endMs: he } };
}
