/**
 * Pure helpers for the «المواعيد» screen in Operations: turn the few fields
 * the cashier fills into one appointments command, and word the day in Arabic.
 * No server imports here: the panel runs in the browser.
 */
import type { AppointmentCommand, OutReason } from '@/lib/appointments/appointmentCommands';

export type PanelWindow = { start: string; end: string; endDayOffset: 0 | 1 };

export type PanelPlan = {
  isWorking: boolean;
  windows: PanelWindow[];
  /** Closed periods inside the day («بريك»). */
  breaks?: PanelWindow[];
  reasonCode: string | null;
};

export type PanelAction =
  | 'mark_out'
  | 'late_start'
  | 'early_leave'
  | 'block_time'
  | 'extra_work'
  | 'set_day_hours'
  | 'transfer'
  | 'split_day'
  | 'last_day';

export const PANEL_ACTIONS: Array<{ id: PanelAction; labelAr: string; hintAr: string }> = [
  { id: 'mark_out', labelAr: 'مش جاي', hintAr: 'اليوم كله، من غير خصم' },
  { id: 'late_start', labelAr: 'هيتأخر', hintAr: 'يبدأ متأخر' },
  { id: 'early_leave', labelAr: 'هيمشي بدري', hintAr: 'يخلص بدري' },
  { id: 'block_time', labelAr: 'بريك', hintAr: 'يقفل فترة جوه اليوم' },
  { id: 'transfer', labelAr: 'انقل لفرع تاني', hintAr: 'اليوم كله أو جزء منه' },
  { id: 'split_day', labelAr: 'يومه بين الفرعين', hintAr: 'ساعات هنا وساعات هناك ويرجع' },
  { id: 'extra_work', labelAr: 'جاي زيادة', hintAr: 'يوم إجازته أو ساعات زيادة' },
  { id: 'set_day_hours', labelAr: 'ساعات مختلفة', hintAr: 'ساعات اليوم من الأول' },
  { id: 'last_day', labelAr: 'آخر يوم ليه', hintAr: 'ساب الشغل، للمدير بس' },
];

export const OUT_REASONS: Array<{ id: OutReason; labelAr: string }> = [
  { id: 'absence', labelAr: 'غياب' },
  { id: 'sick', labelAr: 'تعبان' },
  { id: 'leave', labelAr: 'إجازة' },
];

export type PanelForm = {
  reason: OutReason;
  start: string;
  end: string;
  /** extra_work only: use the barber's usual hours instead of start/end. */
  useOwnHours: boolean;
  /** last_day only: the last working date, YYYY-MM-DD. Empty means the open date. */
  day: string;
  /** split_day only: the other branch and the hours there (start/end are the day at home). */
  toBranchId: number;
  awayStart: string;
  awayEnd: string;
  note: string;
};

export const EMPTY_FORM: PanelForm = {
  reason: 'absence',
  start: '',
  end: '',
  useOwnHours: true,
  day: '',
  toBranchId: 0,
  awayStart: '',
  awayEnd: '',
  note: '',
};

/**
 * «يومه بين الفرعين» opens with the barber's day as it is: from his first start
 * to his last end at this branch.
 */
export function splitDayFormFor(plan: PanelPlan | null, toBranchId: number): PanelForm {
  const ws = plan?.isWorking ? plan.windows : [];
  return {
    ...EMPTY_FORM,
    toBranchId,
    start: ws[0]?.start ?? '',
    end: ws[ws.length - 1]?.end ?? '',
  };
}

const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function toMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/**
 * The day's late hours (before 04:00) belong to the night after. A window
 * whose end is at or before its start runs past midnight.
 */
function endOffset(start: string, end: string): 0 | 1 {
  return toMin(end) <= toMin(start) ? 1 : 0;
}

export type BuildResult = { ok: true; command: AppointmentCommand } | { ok: false; errorAr: string };

export function buildEmployeeCommand(
  action: Exclude<PanelAction, 'transfer'>,
  empId: number,
  date: string,
  form: PanelForm,
): BuildResult {
  const note = form.note.trim() || undefined;
  const needStart = action === 'late_start' || action === 'block_time' || action === 'set_day_hours' || action === 'split_day' || (action === 'extra_work' && !form.useOwnHours);
  const needEnd = action === 'early_leave' || action === 'block_time' || action === 'set_day_hours' || action === 'split_day' || (action === 'extra_work' && !form.useOwnHours);
  if (needStart && !HHMM.test(form.start)) return { ok: false, errorAr: 'اختار وقت البداية' };
  if (needEnd && !HHMM.test(form.end)) return { ok: false, errorAr: 'اختار وقت النهاية' };
  if (needStart && needEnd && form.start === form.end) return { ok: false, errorAr: 'البداية والنهاية نفس الوقت' };

  if (action === 'split_day') {
    if (!form.toBranchId) return { ok: false, errorAr: 'اختار الفرع التاني' };
    if (!HHMM.test(form.awayStart)) return { ok: false, errorAr: 'اختار هيبدأ امتى في الفرع التاني' };
    if (!HHMM.test(form.awayEnd)) return { ok: false, errorAr: 'اختار هيخلص امتى في الفرع التاني' };
    if (form.awayStart === form.awayEnd) return { ok: false, errorAr: 'البداية والنهاية نفس الوقت' };
    return {
      ok: true,
      command: {
        kind: 'split_day',
        empId,
        date,
        toBranchId: form.toBranchId,
        home: { start: form.start, end: form.end },
        away: { start: form.awayStart, end: form.awayEnd },
        note,
      },
    };
  }

  switch (action) {
    case 'last_day': {
      const day = form.day || date;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, errorAr: 'اختار آخر يوم' };
      return { ok: true, command: { kind: 'last_day', empId, date: day, note } };
    }
    case 'mark_out':
      return { ok: true, command: { kind: 'mark_out', empId, date, reason: form.reason, note } };
    case 'late_start':
      return { ok: true, command: { kind: 'late_start', empId, date, start: form.start, note } };
    case 'early_leave':
      // Anything before 04:00 is the night after the business date.
      return {
        ok: true,
        command: { kind: 'early_leave', empId, date, end: form.end, endDayOffset: toMin(form.end) < 4 * 60 ? 1 : 0, note },
      };
    case 'block_time':
    case 'set_day_hours': {
      const w = { start: form.start, end: form.end, endDayOffset: endOffset(form.start, form.end) };
      return { ok: true, command: { kind: action, empId, date, windows: [w], note } };
    }
    case 'extra_work': {
      if (form.useOwnHours) {
        // The service fills the window from the barber's usual hours.
        return { ok: true, command: { kind: 'extra_work', empId, date, windows: [], useOwnHours: true, note } };
      }
      const w = { start: form.start, end: form.end, endDayOffset: endOffset(form.start, form.end) };
      return { ok: true, command: { kind: 'extra_work', empId, date, windows: [w], note } };
    }
  }
}

export type BranchForm = { closed: boolean; open: string; close: string; note: string };

export function buildBranchCommand(date: string, form: BranchForm): BuildResult {
  const note = form.note.trim() || undefined;
  if (form.closed) return { ok: true, command: { kind: 'branch_day', date, closed: true, note } };
  if (!HHMM.test(form.open)) return { ok: false, errorAr: 'اختار الفرع هيفتح امتى' };
  if (!HHMM.test(form.close)) return { ok: false, errorAr: 'اختار الفرع هيقفل امتى' };
  if (form.open === form.close) return { ok: false, errorAr: 'الفتح والقفل نفس الوقت' };
  return {
    ok: true,
    command: { kind: 'branch_day', date, closed: false, open: form.open, close: form.close, endDayOffset: endOffset(form.open, form.close), note },
  };
}

/** 13:30 → «1:30 م». Barbers read 12-hour time. */
export function formatTimeAr(hhmm: string): string {
  if (!HHMM.test(hhmm)) return hhmm;
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h < 12 ? 'ص' : 'م';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function formatWindowsAr(windows: PanelWindow[]): string {
  if (!windows.length) return '';
  return windows.map((w) => `${formatTimeAr(w.start)} لـ ${formatTimeAr(w.end)}`).join(' و ');
}

const OWN_REASON_AR: Record<string, string> = {
  OUT_ABSENCE: 'غياب',
  OUT_SICK: 'تعبان',
  OUT_LEAVE: 'إجازة',
  LAST_DAY_PASSED: 'بعد آخر يوم ليه',
  NOT_ON_BRANCH_TEAM: 'مش في الفرع ده',
};

export function planLineAr(plan: PanelPlan | null, reasonAr: (code: string | null) => string | null): string {
  if (!plan) return 'مش متاح';
  if (plan.isWorking && plan.windows.length) {
    const line = formatWindowsAr(plan.windows);
    return plan.breaks?.length ? `${line} · بريك ${formatWindowsAr(plan.breaks)}` : line;
  }
  const code = plan.reasonCode;
  const label = (code && OWN_REASON_AR[code]) || reasonAr(code);
  return label ? `مش شغال: ${label}` : 'مش شغال';
}

/** «1:30 م» from an ISO time, read in Cairo. */
export function isoTimeAr(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return formatTimeAr(`${hh === '24' ? '00' : hh}:${mm}`);
}

export function affectedKindAr(kind: string): string {
  if (kind === 'booking') return 'حجز';
  if (kind === 'hold') return 'حجز لسه بيتأكد';
  if (kind === 'queue') return 'دور';
  return kind;
}

/** What goes over the wire: own-hours extra work sends no windows at all. */
export function toRequestCommand(cmd: AppointmentCommand): Record<string, unknown> {
  if (cmd.kind === 'extra_work' && cmd.useOwnHours && !cmd.windows.length) {
    const { windows: _w, ...rest } = cmd;
    void _w;
    return rest;
  }
  return { ...cmd };
}

/** Cairo calendar date of an ISO time, YYYY-MM-DD. */
export function isoCairoDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d);
}

/** «الخميس 1/1» for a booking on another day than the one open. */
export function isoDayAr(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', weekday: 'long', day: 'numeric', month: 'numeric' }).format(d);
}
