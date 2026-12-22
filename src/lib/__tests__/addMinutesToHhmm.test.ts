import { describe, expect, it } from 'vitest';
import { addMinutesToHhmm } from '@/lib/bookingDateTime';

describe('addMinutesToHhmm', () => {
  it('adds a service plan to the start time', () => {
    expect(addMinutesToHhmm('21:00', 120)).toBe('23:00');
    expect(addMinutesToHhmm('21:00', 90)).toBe('22:30');
    expect(addMinutesToHhmm('09:15', 30)).toBe('09:45');
  });

  it('accepts a time that carries seconds', () => {
    expect(addMinutesToHhmm('21:00:00', 45)).toBe('21:45');
  });

  it('wraps past midnight like the canonical booking path', () => {
    expect(addMinutesToHhmm('23:30', 90)).toBe('01:00');
    expect(addMinutesToHhmm('23:00', 120)).toBe('01:00');
  });

  it('returns the start time when the plan is empty', () => {
    expect(addMinutesToHhmm('21:00', 0)).toBe('21:00');
  });
});
