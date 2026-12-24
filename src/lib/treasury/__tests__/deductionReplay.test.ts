import { describe, expect, it } from 'vitest';
import { deductionCommandHash, parseDeductionRequestKey } from '../deductionReplay';

describe('deduction command replay fingerprint', () => {
  const base = { branchId: 2, businessDayId: 3, shiftId: 4, date: '2026-12-21',
    employeeId: 5, amountCents: 2500, methodId: 6, notes: '' };
  it('accepts a stable canonical v4 key only', () => {
    expect(parseDeductionRequestKey('12345678-ABCD-4123-8123-123456789ABC')).toBe('12345678-abcd-4123-8123-123456789abc');
    for (const invalid of [null,'','anything','12345678-abcd-1123-8123-123456789abc',' 12345678-abcd-4123-8123-123456789abc']) {
      expect(parseDeductionRequestKey(invalid)).toBeNull();
    }
  });
  it('treats each financial input change as reuse conflict', () => {
    expect(deductionCommandHash({ ...base })).toBe(deductionCommandHash(base));
    for (const change of [{ branchId: 12 }, { businessDayId: 13 }, { shiftId: 14 }, { date: '2026-12-22' },
      { employeeId: 15 }, { amountCents: 2501 }, { methodId: 16 }, { notes: 'reason' }]) {
      expect(deductionCommandHash({ ...base, ...change })).not.toBe(deductionCommandHash(base));
    }
  });
});
