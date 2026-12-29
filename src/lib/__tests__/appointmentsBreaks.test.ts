import { describe, expect, it } from 'vitest';
import { breaksForPlan } from '@/lib/appointments/appointmentCommandService';
import { planLineAr } from '@/lib/appointments/appointmentsPanelModel';
import { salonDateTimeToMs } from '@/lib/publicBookingHelpers';

const D = '2026-12-29';
const TZ = 'Africa/Cairo';
const ms = (date: string, hhmm: string) => salonDateTimeToMs(date, hhmm, TZ);

function plan(blocks: Array<[string, string, string, string]>) {
  return {
    businessDate: D,
    effectiveWindows: [
      { start: '12:00', end: '01:00', endDayOffset: 1 as const, startMs: ms(D, '12:00'), endMs: ms('2026-12-30', '01:00') },
    ],
    effSched: {
      isWorking: true,
      start: '12:00',
      end: '01:00',
      appliedOverride: null,
      blockedIntervals: blocks.map(([d1, s, d2, e]) => ({ startMs: ms(d1, s), endMs: ms(d2, e), reason: 'x' })),
    },
  };
}

describe('appointments screen shows a break', () => {
  it('turns a blocked interval inside the day into a break in salon time', () => {
    expect(breaksForPlan(plan([[D, '15:00', D, '16:00']]))).toEqual([{ start: '15:00', end: '16:00', endDayOffset: 0 }]);
  });

  it('clips a block to the working window and marks the night after', () => {
    expect(breaksForPlan(plan([['2026-12-30', '00:30', '2026-12-30', '02:00']]))).toEqual([
      { start: '00:30', end: '01:00', endDayOffset: 1 },
    ]);
  });

  it('ignores a block outside working time', () => {
    expect(breaksForPlan(plan([[D, '09:00', D, '11:00']]))).toEqual([]);
  });

  it('the day line names the break, so the review sees a change', () => {
    const before = { isWorking: true, windows: [{ start: '12:00', end: '23:00', endDayOffset: 0 as const }], reasonCode: null };
    const after = { ...before, breaks: [{ start: '15:00', end: '16:00', endDayOffset: 0 as const }] };
    const r = () => null;
    expect(planLineAr(after, r)).toContain('بريك');
    expect(planLineAr(after, r)).not.toBe(planLineAr(before, r));
  });
});
