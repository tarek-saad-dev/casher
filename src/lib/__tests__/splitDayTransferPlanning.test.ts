/**
 * Split-day transfer planning: a barber works part of a day in one branch and
 * part in another, planned ahead. Booking must follow the transfer's own hours,
 * not the wall clock, in both the legacy day plan and the V2 projection.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  carveTransferAwayRanges,
  isTransferInBookableForPlanning,
  isTransferOutRemovingSourceForPlanning,
  splitDayTransferPlanningEnabled,
  splitDayTravelBufferMinutes,
  transferInWindowsToDayPlan,
} from '@/lib/availability/splitDayTransferPlanning';
import { buildEmployeeDayPlanFromInputs } from '@/lib/availability/resolveEmployeeDayPlan';
import type { EmployeeDayPlanBatchInputs } from '@/lib/availability/loadEmployeeDayPlanInputsBatch';
import type { WorkingWindowRow } from '@/lib/availability/loadWorkingWindowsBatch';
import { salonDateTimeToMs } from '@/lib/publicBookingHelpers';
import { applyTransferRowToDayLayers } from '@/lib/booking/projection/transferDayLayer';
import {
  applyEffectiveDayLayers,
  bitmapFromNormalizedWeeklyPlan,
  normalizeWeeklyBaselinePlan,
  type EffectiveDayLayerInputs,
} from '@/lib/booking/domain';

vi.mock('server-only', () => ({}));

const TZ = 'Africa/Cairo';
const DATE = '2027-01-07'; // a Thursday a week out
const ON = { SPLIT_DAY_TRANSFER_PLANNING_ENABLED: 'true' };
const OFF = {};

function inputs(row: WorkingWindowRow): EmployeeDayPlanBatchInputs {
  return {
    windowsMap: new Map([[7, row]]),
    overridesMap: new Map(),
    freelanceUnlocks: new Map(),
    attendanceMap: new Map(),
    dayOffEmpIds: new Set(),
    absentEmpIds: new Set(),
    timezone: TZ,
    dailyAdjustmentsMap: new Map(),
  };
}

function plan(row: WorkingWindowRow) {
  return buildEmployeeDayPlanFromInputs({
    empId: 7,
    branchId: 1,
    businessDate: DATE,
    inputs: inputs(row),
  });
}

const spans = (p: ReturnType<typeof plan>) =>
  p.effectiveWindows.map((w) => `${w.start}-${w.end}${w.endDayOffset ? '+1' : ''}`);

describe('split-day flag and buffer', () => {
  it('is off unless explicitly true', () => {
    expect(splitDayTransferPlanningEnabled(OFF)).toBe(false);
    expect(splitDayTransferPlanningEnabled({ SPLIT_DAY_TRANSFER_PLANNING_ENABLED: '1' })).toBe(false);
    expect(splitDayTransferPlanningEnabled(ON)).toBe(true);
  });

  it('buffer defaults to the documented 60 minutes and accepts a sane override', () => {
    expect(splitDayTravelBufferMinutes({})).toBe(60);
    expect(splitDayTravelBufferMinutes({ SPLIT_DAY_TRAVEL_BUFFER_MINUTES: '30' })).toBe(30);
    expect(splitDayTravelBufferMinutes({ SPLIT_DAY_TRAVEL_BUFFER_MINUTES: '0' })).toBe(0);
    expect(splitDayTravelBufferMinutes({ SPLIT_DAY_TRAVEL_BUFFER_MINUTES: 'x' })).toBe(60);
    expect(splitDayTravelBufferMinutes({ SPLIT_DAY_TRAVEL_BUFFER_MINUTES: '999' })).toBe(60);
  });
});

describe('roster rules', () => {
  it('flag off keeps the clock rules exactly', () => {
    expect(isTransferInBookableForPlanning({ clockDestinationActive: false, env: OFF })).toBe(false);
    expect(isTransferInBookableForPlanning({ clockDestinationActive: true, env: OFF })).toBe(true);
    expect(
      isTransferOutRemovingSourceForPlanning({
        range: { start: '17:00', end: '00:00' },
        clockSourceInactive: true,
        env: OFF,
      }),
    ).toBe(true);
  });

  it('flag on lists the destination ahead of time and keeps the source for timed trips', () => {
    expect(isTransferInBookableForPlanning({ clockDestinationActive: false, env: ON })).toBe(true);
    expect(
      isTransferOutRemovingSourceForPlanning({
        range: { start: '17:00', end: '00:00' },
        clockSourceInactive: true,
        env: ON,
      }),
    ).toBe(false);
    expect(
      isTransferOutRemovingSourceForPlanning({
        range: { start: null, end: null },
        clockSourceInactive: false,
        env: ON,
      }),
    ).toBe(true);
  });
});

describe('carving the source day', () => {
  const base = [
    {
      start: '13:00',
      end: '00:00',
      endDayOffset: 1 as const,
      startMs: salonDateTimeToMs(DATE, '13:00', TZ),
      endMs: salonDateTimeToMs('2027-01-08', '00:00', TZ),
    },
  ];

  it('4 hours in Gleem then Camp from 17:00: Gleem keeps 13:00-16:00 with a 60 min buffer', () => {
    const out = carveTransferAwayRanges({
      windows: base,
      ranges: [{ start: '17:00', end: '00:00' }],
      businessDate: DATE,
      timezone: TZ,
      bufferMinutes: 60,
    });
    expect(out.carved).toBe(true);
    expect(out.windows.map((w) => `${w.start}-${w.end}`)).toEqual(['13:00-16:00']);
  });

  it('a trip in the middle of the day leaves time before and after it', () => {
    const out = carveTransferAwayRanges({
      windows: base,
      ranges: [{ start: '16:00', end: '19:00' }],
      businessDate: DATE,
      timezone: TZ,
      bufferMinutes: 30,
    });
    expect(out.windows.map((w) => `${w.start}-${w.end}${w.endDayOffset ? '+1' : ''}`)).toEqual([
      '13:00-15:30',
      '19:30-00:00+1',
    ]);
  });

  it('an open-ended trip removes the rest of the day', () => {
    const out = carveTransferAwayRanges({
      windows: base,
      ranges: [{ start: '20:00', end: null }],
      businessDate: DATE,
      timezone: TZ,
      bufferMinutes: 0,
    });
    expect(out.windows.map((w) => `${w.start}-${w.end}`)).toEqual(['13:00-20:00']);
  });

  it('a trip after midnight is placed on the next calendar day', () => {
    const out = carveTransferAwayRanges({
      windows: base,
      ranges: [{ start: '22:00', end: '01:00' }],
      businessDate: DATE,
      timezone: TZ,
      bufferMinutes: 0,
    });
    expect(out.windows.map((w) => `${w.start}-${w.end}`)).toEqual(['13:00-22:00']);
  });

  it('destination windows come from the transfer hours, overnight included', () => {
    const w = transferInWindowsToDayPlan({
      businessDate: DATE,
      ranges: [{ start: '17:00', end: '01:00' }],
      timezone: TZ,
    });
    expect(w.map((x) => `${x.start}-${x.end}${x.endDayOffset ? '+1' : ''}`)).toEqual([
      '17:00-01:00+1',
    ]);
  });
});

describe('day plan with split-day rows', () => {
  it('source: weekly hours minus the trip', () => {
    const p = plan({
      isWorkingDay: true,
      startTime: '13:00',
      endTime: '00:00',
      source: 'BRANCH_WEEKLY',
      transferOutRanges: [{ start: '17:00', end: '00:00' }],
    });
    expect(p.isWorking).toBe(true);
    expect(spans(p)).toEqual(['13:00-16:00']);
    expect(p.warnings).toContain('SPLIT_DAY_TRANSFER_OUT');
  });

  it('source: a trip covering the whole shift reads as working in another branch', () => {
    const p = plan({
      isWorkingDay: true,
      startTime: '13:00',
      endTime: '17:00',
      source: 'BRANCH_WEEKLY',
      transferOutRanges: [{ start: '13:00', end: '17:00' }],
    });
    expect(p.isWorking).toBe(false);
    expect(p.denyReasonCode).toBe('TRANSFERRED_TO_OTHER_BRANCH');
  });

  it('destination: transfer hours are added to weekly hours there', () => {
    const p = plan({
      isWorkingDay: true,
      startTime: '13:00',
      endTime: '16:00',
      source: 'BRANCH_WEEKLY',
      transferInWindows: [{ start: '20:00', end: '23:00' }],
    });
    expect(spans(p)).toEqual(['13:00-16:00', '20:00-23:00']);
  });

  it('rows without split-day fields behave as before', () => {
    const p = plan({
      isWorkingDay: true,
      startTime: '13:00',
      endTime: '00:00',
      source: 'BRANCH_WEEKLY',
    });
    expect(spans(p)).toEqual(['13:00-00:00+1']);
  });
});

describe('V2 projection parity', () => {
  const baselineInputs = {
    key: { employeeId: 7, branchId: 1, dayOfWeek: 4 as const },
    employeeWindows: [{ startHhmm: '13:00', endHhmm: '00:00' }],
    isEmployeeWorkingDay: true,
    branchHours: { startHhmm: '11:00', endHhmm: '02:00' },
    branchIsOpen: true,
  };
  const baselinePlan = normalizeWeeklyBaselinePlan(baselineInputs);
  const baselineBitmap = bitmapFromNormalizedWeeklyPlan(baselinePlan);

  function build(layers: EffectiveDayLayerInputs) {
    return applyEffectiveDayLayers({
      key: { employeeId: 7, branchId: 1, businessDate: DATE },
      baselinePlan,
      baselineBitmap,
      baselineFingerprint: 'base',
      layers,
    }).freeRanges;
  }

  it('flag off: a timed trip still clears the whole source day (unchanged)', () => {
    const layers: EffectiveDayLayerInputs = {};
    applyTransferRowToDayLayers(
      layers,
      { isFromBranch: true, isToBranch: false, start: '17:00', end: '00:00' },
      OFF,
    );
    expect(build(layers)).toEqual([]);
  });

  it('flag on: the source keeps 13:00-16:00, same as the legacy day plan', () => {
    const layers: EffectiveDayLayerInputs = {};
    applyTransferRowToDayLayers(
      layers,
      { isFromBranch: true, isToBranch: false, start: '17:00', end: '00:00' },
      ON,
    );
    expect(build(layers)).toEqual([{ startMin: 13 * 60, endMin: 16 * 60 }]);
  });

  it('flag on: transfer-in hours are added to weekly hours at the destination', () => {
    const layers: EffectiveDayLayerInputs = {};
    applyTransferRowToDayLayers(
      layers,
      { isFromBranch: false, isToBranch: true, start: '22:00', end: '02:00' },
      ON,
    );
    expect(build(layers)).toEqual([{ startMin: 13 * 60, endMin: 26 * 60 }]);
  });

  it('flag off: transfer-in replaces the day with the transfer window (unchanged)', () => {
    const layers: EffectiveDayLayerInputs = {};
    applyTransferRowToDayLayers(
      layers,
      { isFromBranch: false, isToBranch: true, start: '15:00', end: '17:00' },
      OFF,
    );
    expect(build(layers)).toEqual([{ startMin: 15 * 60, endMin: 17 * 60 }]);
  });
});
