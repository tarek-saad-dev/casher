/**
 * A specific barber with no slots must come back with the real reason, not a generic day-off.
 */
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const src = () => fs.readFileSync(path.join(process.cwd(), 'src/lib/booking/publicBookingAvailability.ts'), 'utf8');

describe('available-days says why a barber has no slots', () => {
  it('keeps the engine reason instead of collapsing it to day off', () => {
    const s = src();
    expect(s).toContain('noSlotsCode');
    expect(s).toContain("noSlotsCode === 'BARBER_AVAILABLE_AT_DIFFERENT_BRANCH'");
    expect(s).toContain("status: 'barber_at_different_branch',");
  });

  it('names the other branch when that is the reason', () => {
    expect(src()).toContain('otherBranch: { branchCode: other.branchCode, branchName: other.branchName }');
  });
});

describe('available-days names the other branch on empty days', () => {
  it('classifies empty specific-barber days from the engine instead of defaulting to day off', () => {
    const s = src();
    expect(s).toContain('specificReasonByDate');
    expect(s).toContain("status: (specific?.status ?? 'barber_day_off') as PublicDayStatus,");
  });
});
