/**
 * Appointments screen commands: parse, map to one daily adjustment, and
 * preview with the real day-plan builder (same engine as booking).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AppointmentCommandError,
  findAffectedOccupancy,
  parseAppointmentCommand,
  planAdjustmentForCommand,
  simulateDayPlan,
  type OccupiedInterval,
} from '@/lib/appointments/appointmentCommands';
import type { EmployeeDayPlanBatchInputs } from '@/lib/availability/loadEmployeeDayPlanInputsBatch';
import { salonDateTimeToMs } from '@/lib/publicBookingHelpers';

vi.mock('server-only', () => ({}));

const TZ = 'Africa/Cairo';
const DATE = '2027-01-05';
const NEXT = '2027-01-06';
const EMP = 9;

function inputs(start = '13:00', end = '00:00'): EmployeeDayPlanBatchInputs {
  return {
    windowsMap: new Map([[EMP, { isWorkingDay: true, startTime: start, endTime: end, source: 'BRANCH_WEEKLY' }]]),
    overridesMap: new Map(),
    freelanceUnlocks: new Map(),
    attendanceMap: new Map(),
    dayOffEmpIds: new Set(),
    absentEmpIds: new Set(),
    timezone: TZ,
    dailyAdjustmentsMap: new Map(),
  };
}

const at = (hhmm: string, next = false) => salonDateTimeToMs(next ? NEXT : DATE, hhmm, TZ);
const booking = (id: number, s: string, e: string, next = false): OccupiedInterval => ({
  kind: 'booking', id, code: `B${id}`, empId: EMP, startMs: at(s, next), endMs: at(e, next), customerName: null,
});
const spans = (p: ReturnType<typeof simulateDayPlan>) =>
  p.effectiveWindows.map((w) => `${w.start}-${w.end}${w.endDayOffset ? '+1' : ''}`);

function run(raw: Record<string, unknown>, base = inputs()) {
  const cmd = parseAppointmentCommand({ empId: EMP, date: DATE, ...raw });
  if (cmd.kind === 'branch_day' || cmd.kind === 'last_day') throw new Error('employee day-adjustment command expected');
  const before = simulateDayPlan({ inputs: base, empId: EMP, branchId: 1, businessDate: DATE });
  const adjustment = planAdjustmentForCommand(cmd, before, TZ);
  const after = simulateDayPlan({ inputs: base, empId: EMP, branchId: 1, businessDate: DATE, adjustment });
  return { before, adjustment, after };
}

describe('parse', () => {
  it('rejects bad input with Arabic messages', () => {
    expect(() => parseAppointmentCommand(null)).toThrow(AppointmentCommandError);
    expect(() => parseAppointmentCommand({ kind: 'mark_out', empId: EMP, date: '2027-02-30', reason: 'sick' })).toThrow('التاريخ');
    expect(() => parseAppointmentCommand({ kind: 'mark_out', empId: EMP, date: DATE })).toThrow('السبب');
    expect(() => parseAppointmentCommand({ kind: 'block_time', empId: EMP, date: DATE, windows: [{ start: '25:00', end: '26:00' }] })).toThrow();
    expect(() => parseAppointmentCommand({ kind: 'branch_day', date: DATE, closed: false, open: '10:00', close: '10:00' })).toThrow();
  });

  it('accepts a closed branch day without hours', () => {
    expect(parseAppointmentCommand({ kind: 'branch_day', date: DATE, closed: true })).toMatchObject({ kind: 'branch_day', closed: true, open: null });
  });
});

describe('employee commands through the real day plan', () => {
  it('mark_out closes the day and flags every booking', () => {
    const { adjustment, after } = run({ kind: 'mark_out', reason: 'sick' });
    expect(adjustment).toMatchObject({ adjustmentType: 'CLOSE_DAY', reasonCode: 'OUT_SICK' });
    expect(after.isWorking).toBe(false);
    expect(findAffectedOccupancy(after, [booking(1, '14:00', '14:30'), booking(2, '23:30', '00:00', true)]).map((b) => b.id)).toEqual([1, 2]);
  });

  it('late_start keeps the rest of the day', () => {
    const { adjustment, after } = run({ kind: 'late_start', start: '17:00' });
    expect(adjustment.adjustmentType).toBe('REPLACE_WINDOWS');
    expect(spans(after)).toEqual(['17:00-00:00+1']);
    expect(findAffectedOccupancy(after, [booking(1, '14:00', '14:30'), booking(2, '18:00', '18:30')]).map((b) => b.id)).toEqual([1]);
  });

  it('early_leave after midnight is read on the night after', () => {
    const { after } = run({ kind: 'early_leave', end: '00:30' }, inputs('13:00', '02:00'));
    expect(spans(after)).toEqual(['13:00-00:30+1']);
    expect(findAffectedOccupancy(after, [booking(1, '00:15', '00:45', true)]).map((b) => b.id)).toEqual([1]);
  });

  it('early_leave before the start is refused', () => {
    expect(() => run({ kind: 'early_leave', end: '13:00', endDayOffset: 0 })).toThrow('مش جاي');
  });

  it('block_time checks every blocked period, not only the first', () => {
    const { after } = run({
      kind: 'block_time',
      windows: [{ start: '15:00', end: '16:00' }, { start: '20:00', end: '21:00' }],
    });
    const hit = findAffectedOccupancy(after, [booking(1, '15:30', '16:00'), booking(2, '20:30', '21:00'), booking(3, '18:00', '18:30')]);
    expect(hit.map((b) => b.id)).toEqual([1, 2]);
  });

  it('extra_work opens a weekly day off', () => {
    const off: EmployeeDayPlanBatchInputs = { ...inputs(), windowsMap: new Map([[EMP, { isWorkingDay: false, startTime: null, endTime: null, source: 'BRANCH_WEEKLY' }]]) };
    const { before, after } = run({ kind: 'extra_work', windows: [{ start: '18:00', end: '23:00' }] }, off);
    expect(before.isWorking).toBe(false);
    expect(spans(after)).toEqual(['18:00-23:00']);
  });

  it('set_day_hours replaces the day', () => {
    const { after } = run({ kind: 'set_day_hours', windows: [{ start: '17:00', end: '00:00' }] });
    expect(spans(after)).toEqual(['17:00-00:00+1']);
  });

  it('late_start on a day off says he is not working that day', () => {
    const off: EmployeeDayPlanBatchInputs = { ...inputs(), windowsMap: new Map() };
    expect(() => run({ kind: 'late_start', start: '17:00' }, off)).toThrow('مش شغال');
  });
});

describe('branch day through the real day plan', () => {
  it('closed date removes the barber windows', () => {
    const after = simulateDayPlan({
      inputs: inputs(), empId: EMP, branchId: 1, businessDate: DATE,
      branchDayHours: { isClosed: true, openTime: null, closeTime: null, endDayOffset: 0 },
    });
    expect(after.isWorking).toBe(false);
    expect(after.denyReasonCode).toBe('BRANCH_CLOSED');
  });
});

import { canRunAppointmentCommand } from '@/lib/appointments/appointmentCommands';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('who can run what', () => {
  const today = DATE;
  const out = parseAppointmentCommand({ kind: 'mark_out', empId: EMP, date: today, reason: 'sick' });
  const later = parseAppointmentCommand({ kind: 'mark_out', empId: EMP, date: NEXT, reason: 'sick' });
  const branch = parseAppointmentCommand({ kind: 'branch_day', date: today, closed: true });
  it('cashier: today, barber by barber only', () => {
    expect(canRunAppointmentCommand(out, false, today)).toBe(true);
    expect(canRunAppointmentCommand(later, false, today)).toBe(false);
    expect(canRunAppointmentCommand(branch, false, today)).toBe(false);
  });
  it('manager: everything', () => {
    expect(canRunAppointmentCommand(later, true, today)).toBe(true);
    expect(canRunAppointmentCommand(branch, true, today)).toBe(true);
  });
});

describe('service contracts', () => {
  const svc = readFileSync(join(process.cwd(), 'src/lib/appointments/appointmentCommandService.ts'), 'utf8');
  const route = readFileSync(join(process.cwd(), 'src/app/api/operations/appointments/route.ts'), 'utf8');
  it('never messages customers and never writes legacy overrides', () => {
    expect(svc).not.toMatch(/WhatsApp|scheduleBookingEventWhatsApp|TblEmpScheduleOverrides|TblEmpWorkSchedule\b/);
  });
  it('apply refuses a stale preview and the route is off by default', () => {
    expect(svc).toContain('CHANGED_SINCE_PREVIEW');
    expect(route).toContain('appointmentsPanelEnabled()');
    expect(route).not.toMatch(/^export (function|const) (?!GET|POST|runtime)/m);
  });
});

describe('extra work with the barber own hours', () => {
  it('parses without windows when useOwnHours is set', () => {
    expect(parseAppointmentCommand({ kind: 'extra_work', empId: EMP, date: DATE, useOwnHours: true })).toMatchObject({ useOwnHours: true, windows: [] });
    expect(() => parseAppointmentCommand({ kind: 'extra_work', empId: EMP, date: DATE })).toThrow();
  });
});
