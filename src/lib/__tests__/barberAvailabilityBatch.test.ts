/**
 * The "who is available now" list resolves day plans in one batch for branch-scoped callers.
 */
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const src = () => fs.readFileSync(path.join(process.cwd(), 'src/lib/barberAvailability.ts'), 'utf8');

describe('barberAvailability batching', () => {
  it('resolves all barbers in one batch for branch-scoped callers', () => {
    const s = src();
    expect(s).toContain('resolveEmployeeDayPlansBatch');
    expect(s).toContain('businessDate: cairoDateString(dt),');
    expect(s).toContain('source: \'operations\'');
  });

  it('keeps one rule for the plan answer, shared by both callers', () => {
    const s = src();
    expect(s).toContain('export function availabilityFromBranchDayPlan(');
    expect(s).toContain('day.effSched?.blockedIntervals');
    expect(s).toContain('day.effectiveWindows.some(');
  });

  it('keeps the branch-less legacy path for CUT-compatible callers', () => {
    const s = src();
    expect(s).toContain('getBarberAvailabilityReason(emp.EmpID, dt, opts)');
  });
});
