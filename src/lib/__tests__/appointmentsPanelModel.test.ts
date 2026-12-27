import { describe, expect, it } from 'vitest';
import {
  EMPTY_FORM,
  buildBranchCommand,
  buildEmployeeCommand,
  formatTimeAr,
  formatWindowsAr,
  planLineAr,
  toRequestCommand,
} from '@/lib/appointments/appointmentsPanelModel';
import { parseAppointmentCommand } from '@/lib/appointments/appointmentCommands';

const D = '2026-12-28';

function roundTrip(cmd: ReturnType<typeof buildEmployeeCommand>) {
  if (!cmd.ok) throw new Error(cmd.errorAr);
  return parseAppointmentCommand(JSON.parse(JSON.stringify(toRequestCommand(cmd.command))));
}

describe('appointments panel commands', () => {
  it('mark_out keeps the reason and nothing else is needed', () => {
    const c = roundTrip(buildEmployeeCommand('mark_out', 7, D, { ...EMPTY_FORM, reason: 'sick' }));
    expect(c).toMatchObject({ kind: 'mark_out', empId: 7, date: D, reason: 'sick' });
  });

  it('late_start needs a start time', () => {
    expect(buildEmployeeCommand('late_start', 7, D, EMPTY_FORM)).toEqual({ ok: false, errorAr: 'اختار وقت البداية' });
    const c = roundTrip(buildEmployeeCommand('late_start', 7, D, { ...EMPTY_FORM, start: '14:00' }));
    expect(c).toMatchObject({ kind: 'late_start', start: '14:00' });
  });

  it('early_leave after midnight belongs to the night after', () => {
    const c = roundTrip(buildEmployeeCommand('early_leave', 7, D, { ...EMPTY_FORM, end: '01:30' }));
    expect(c).toMatchObject({ kind: 'early_leave', end: '01:30', endDayOffset: 1 });
    const d = roundTrip(buildEmployeeCommand('early_leave', 7, D, { ...EMPTY_FORM, end: '20:00' }));
    expect(d).toMatchObject({ endDayOffset: 0 });
  });

  it('a window that ends before it starts runs past midnight', () => {
    const c = roundTrip(buildEmployeeCommand('set_day_hours', 7, D, { ...EMPTY_FORM, start: '18:00', end: '02:00' }));
    expect(c).toMatchObject({ kind: 'set_day_hours', windows: [{ start: '18:00', end: '02:00', endDayOffset: 1 }] });
  });

  it('extra work on own hours sends no windows and still parses', () => {
    const c = roundTrip(buildEmployeeCommand('extra_work', 7, D, { ...EMPTY_FORM, useOwnHours: true }));
    expect(c).toMatchObject({ kind: 'extra_work', useOwnHours: true, windows: [] });
  });

  it('extra work with chosen hours sends one window', () => {
    const c = roundTrip(buildEmployeeCommand('extra_work', 7, D, { ...EMPTY_FORM, useOwnHours: false, start: '12:00', end: '16:00' }));
    expect(c).toMatchObject({ kind: 'extra_work', windows: [{ start: '12:00', end: '16:00' }] });
  });

  it('block time refuses the same start and end', () => {
    expect(buildEmployeeCommand('block_time', 7, D, { ...EMPTY_FORM, start: '15:00', end: '15:00' }).ok).toBe(false);
  });

  it('branch day closed or with hours', () => {
    const closed = buildBranchCommand(D, { closed: true, open: '', close: '', note: '' });
    expect(closed.ok && parseAppointmentCommand(closed.command)).toMatchObject({ kind: 'branch_day', closed: true });
    const hours = buildBranchCommand(D, { closed: false, open: '14:00', close: '01:00', note: '' });
    expect(hours.ok && parseAppointmentCommand(hours.command)).toMatchObject({ closed: false, open: '14:00', close: '01:00', endDayOffset: 1 });
    expect(buildBranchCommand(D, { closed: false, open: '', close: '22:00', note: '' }).ok).toBe(false);
  });
});

describe('appointments panel wording', () => {
  it('12-hour Arabic times', () => {
    expect(formatTimeAr('00:00')).toBe('12 ص');
    expect(formatTimeAr('12:00')).toBe('12 م');
    expect(formatTimeAr('13:30')).toBe('1:30 م');
    expect(formatWindowsAr([{ start: '12:00', end: '22:00', endDayOffset: 0 }])).toBe('12 م لـ 10 م');
  });

  it('plan line says why a barber is off', () => {
    expect(planLineAr({ isWorking: false, windows: [], reasonCode: 'OUT_SICK' }, () => null)).toBe('مش شغال: تعبان');
    expect(planLineAr({ isWorking: false, windows: [], reasonCode: 'X' }, () => 'سبب')).toBe('مش شغال: سبب');
    expect(planLineAr(null, () => null)).toBe('مش متاح');
  });
});

describe('last day', () => {
  it('defaults to the open date and parses', () => {
    const c = roundTrip(buildEmployeeCommand('last_day', 7, D, EMPTY_FORM));
    expect(c).toMatchObject({ kind: 'last_day', empId: 7, date: D });
    const d = roundTrip(buildEmployeeCommand('last_day', 7, D, { ...EMPTY_FORM, day: '2027-01-05' }));
    expect(d).toMatchObject({ date: '2027-01-05' });
  });

  it('only a manager can end a barber', async () => {
    const { canRunAppointmentCommand } = await import('@/lib/appointments/appointmentCommands');
    const cmd = { kind: 'last_day' as const, empId: 7, date: D };
    expect(canRunAppointmentCommand(cmd, false, D)).toBe(false);
    expect(canRunAppointmentCommand(cmd, true, D)).toBe(true);
  });

  it('the after line says the last day passed', () => {
    expect(planLineAr({ isWorking: false, windows: [], reasonCode: 'LAST_DAY_PASSED' }, () => null)).toBe('مش شغال: بعد آخر يوم ليه');
  });
});
