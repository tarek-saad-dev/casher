import { describe, it, expect } from 'vitest';
import { getLaneAvailability, formatCairoClock } from '@/lib/operations/barberLaneAvailability';

// 2027-01-02 is winter: Cairo = UTC+2.
const at = (cairoHhmm: string) => new Date(`2027-01-02T${cairoHhmm}:00+02:00`).getTime();
const iso = (cairoHhmm: string) => new Date(at(cairoHhmm)).toISOString();
const base = {
  shiftStartAt: iso('20:00'),
  shiftEndAt: new Date('2027-01-03T00:00:00+02:00').toISOString(),
  nextAvailableAt: iso('20:00'),
  waitingCount: 0,
  inServiceCount: 0,
  timeline: [] as Array<{ startTime: string; endTime: string; status?: string }>,
};

describe('barber lane availability word', () => {
  it('Ziad at 6:05 PM with a day starting at 8 PM is not «متاح الآن»', () => {
    expect(getLaneAvailability({ ...base, nowMs: at('18:05') })).toEqual({ kind: 'starts_later', label: 'يبدأ 8:00 م' });
  });
  it('free inside the shift', () => {
    expect(getLaneAvailability({ ...base, nowMs: at('20:30') })?.label).toBe('متاح الآن');
  });
  it('busy with a booking right now', () => {
    const timeline = [{ startTime: iso('20:15'), endTime: iso('21:00'), status: 'confirmed' }];
    expect(getLaneAvailability({ ...base, timeline, nowMs: at('20:30') })?.label).toBe('مشغول لحد 9:00 م');
  });
  it('a finished booking does not count', () => {
    const timeline = [{ startTime: iso('20:15'), endTime: iso('21:00'), status: 'completed' }];
    expect(getLaneAvailability({ ...base, timeline, nowMs: at('20:30') })?.kind).toBe('free_now');
  });
  it('after the shift', () => {
    expect(getLaneAvailability({ ...base, nowMs: new Date('2027-01-03T00:10:00+02:00').getTime() })?.label)
      .toBe('مواعيد النهارده خلصت');
  });
  it('waiting customers: the waiting chip says it', () => {
    expect(getLaneAvailability({ ...base, waitingCount: 1, nowMs: at('20:30') })).toBeNull();
  });
  it('old payload without shift times keeps the old word', () => {
    expect(getLaneAvailability({ ...base, shiftStartAt: null, shiftEndAt: null, nowMs: at('18:05') })?.label).toBe('متاح الآن');
  });
  it('formats Cairo time', () => {
    expect(formatCairoClock(iso('11:30'))).toBe('11:30 ص');
    expect(formatCairoClock(iso('00:15'))).toBe('12:15 ص');
  });
});
