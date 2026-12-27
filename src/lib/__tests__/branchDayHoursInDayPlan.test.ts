/**
 * Branch hours for one date (closed day, late open, early close) limit every
 * barber's booking windows in the legacy day plan, like the V2 projection.
 */
import { describe, expect, it, vi } from 'vitest';
import { branchDayHoursEnabled } from '@/lib/availability/branchDayHours';
import { buildEmployeeDayPlanFromInputs } from '@/lib/availability/resolveEmployeeDayPlan';
import type { EmployeeDayPlanBatchInputs } from '@/lib/availability/loadEmployeeDayPlanInputsBatch';

vi.mock('server-only', () => ({}));

const DATE = '2027-01-01';

function plan(branchDayHours: EmployeeDayPlanBatchInputs['branchDayHours']) {
  return buildEmployeeDayPlanFromInputs({
    empId: 5,
    branchId: 1,
    businessDate: DATE,
    inputs: {
      windowsMap: new Map([
        [5, { isWorkingDay: true, startTime: '13:00', endTime: '01:00', source: 'BRANCH_WEEKLY' }],
      ]),
      overridesMap: new Map(),
      freelanceUnlocks: new Map(),
      attendanceMap: new Map(),
      dayOffEmpIds: new Set(),
      absentEmpIds: new Set(),
      timezone: 'Africa/Cairo',
      dailyAdjustmentsMap: new Map(),
      branchDayHours,
    },
  });
}

const spans = (p: ReturnType<typeof plan>) =>
  p.effectiveWindows.map((w) => `${w.start}-${w.end}${w.endDayOffset ? '+1' : ''}`);

describe('branch hours for one date', () => {
  it('switch is off unless explicitly true', () => {
    expect(branchDayHoursEnabled({})).toBe(false);
    expect(branchDayHoursEnabled({ BRANCH_DAY_HOURS_ENABLED: 'true' })).toBe(true);
  });

  it('normal day is unchanged', () => {
    expect(spans(plan(null))).toEqual(['13:00-01:00+1']);
  });

  it('closed day removes every window', () => {
    const p = plan({ isClosed: true, openTime: null, closeTime: null, endDayOffset: 0 });
    expect(p.isWorking).toBe(false);
    expect(p.denyReasonCode).toBe('BRANCH_CLOSED');
  });

  it('late open and early close clip the barber hours', () => {
    const p = plan({ isClosed: false, openTime: '16:00', closeTime: '22:00', endDayOffset: 0 });
    expect(spans(p)).toEqual(['16:00-22:00']);
  });

  it('branch open past midnight keeps the overnight part', () => {
    const p = plan({ isClosed: false, openTime: '15:00', closeTime: '00:30', endDayOffset: 1 });
    expect(spans(p)).toEqual(['15:00-00:30+1']);
  });

  it('branch hours that miss the barber shift read as outside branch hours', () => {
    const p = plan({ isClosed: false, openTime: '09:00', closeTime: '12:00', endDayOffset: 0 });
    expect(p.isWorking).toBe(false);
    expect(p.denyReasonCode).toBe('OUTSIDE_BRANCH_HOURS');
  });
});
