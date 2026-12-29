import { describe, expect, it } from 'vitest';
import { parseAppointmentCommand, splitDayPlan, canRunAppointmentCommand } from '@/lib/appointments/appointmentCommands';
import { buildEmployeeCommand, EMPTY_FORM, splitDayFormFor } from '@/lib/appointments/appointmentsPanelModel';

const D = '2026-12-30';
const TZ = 'Africa/Cairo';

describe('«يومه بين الفرعين»: Gleem 1 PM to 2 AM, Camp Caesar 4 PM to 12 AM', () => {
  it('home keeps the day, and closes the trip with the travel hour each way', () => {
    const p = splitDayPlan({ businessDate: D, home: { start: '13:00', end: '02:00' }, away: { start: '16:00', end: '00:00' }, bufferMinutes: 60, timezone: TZ });
    expect(p.span).toEqual({ start: '13:00', end: '02:00', endDayOffset: 1 });
    expect(p.trip).toEqual({ start: '15:00', end: '01:00', endDayOffset: 1 });
    expect((p.awayMs.endMs - p.awayMs.startMs) / 60_000).toBe(8 * 60);
  });

  it('with no travel time the trip is exactly the hours away', () => {
    const p = splitDayPlan({ businessDate: D, home: { start: '13:00', end: '02:00' }, away: { start: '16:00', end: '00:00' }, bufferMinutes: 0, timezone: TZ });
    expect(p.trip).toEqual({ start: '16:00', end: '00:00', endDayOffset: 1 });
  });

  it('no coming back: the day at home ends when he leaves', () => {
    const p = splitDayPlan({ businessDate: D, home: { start: '13:00', end: '16:00' }, away: { start: '16:00', end: '00:00' }, bufferMinutes: 60, timezone: TZ });
    expect(p.trip).toEqual({ start: '15:00', end: '00:00', endDayOffset: 1 });
  });

  it('refuses times that leave nothing at home, or run backwards', () => {
    expect(() => splitDayPlan({ businessDate: D, home: { start: '16:00', end: '00:00' }, away: { start: '16:30', end: '23:30' }, bufferMinutes: 60, timezone: TZ })).toThrow(/مفيش وقت فاضل/);
    expect(() => splitDayPlan({ businessDate: D, home: { start: '13:00', end: '02:00' }, away: { start: '12:00', end: '15:00' }, bufferMinutes: 60, timezone: TZ })).toThrow(/لازم يبدأ بعد/);
    expect(() => splitDayPlan({ businessDate: D, home: { start: '13:00', end: '02:00' }, away: { start: '01:00', end: '03:00' }, bufferMinutes: 0, timezone: TZ })).toThrow(/قبل نص الليل/);
  });

  it('the screen builds the command the server reads, and a cashier may do it today only', () => {
    const form = { ...splitDayFormFor({ isWorking: true, windows: [{ start: '13:00', end: '02:00', endDayOffset: 1 }], reasonCode: null }, 3), awayStart: '16:00', awayEnd: '00:00' };
    expect(form).toMatchObject({ start: '13:00', end: '02:00', toBranchId: 3 });
    const built = buildEmployeeCommand('split_day', 8, D, form);
    if (!built.ok) throw new Error(built.errorAr);
    const cmd = parseAppointmentCommand(JSON.parse(JSON.stringify(built.command)));
    expect(cmd).toEqual({ kind: 'split_day', empId: 8, date: D, toBranchId: 3, home: { start: '13:00', end: '02:00' }, away: { start: '16:00', end: '00:00' }, note: undefined });
    expect(canRunAppointmentCommand(cmd, false, D)).toBe(true);
    expect(canRunAppointmentCommand(cmd, false, '2026-12-29')).toBe(false);
    expect(buildEmployeeCommand('split_day', 8, D, { ...EMPTY_FORM, start: '13:00', end: '02:00' })).toEqual({ ok: false, errorAr: 'اختار الفرع التاني' });
  });
});
