import { describe, expect, it } from 'vitest';
import { deriveMemberMoveRevision } from '../memberRescheduleRevision';

const evidence = {
  owner: { tenantId: '11111111-1111-1111-1111-111111111111', accountId: '22222222-2222-2222-2222-222222222222', clientId: 1 },
  booking: { bookingId: 3, bookingCode: 'ABC123', branchId: 7, branchCode: 'GLEEM', employeeId: 5, status: 'confirmed', startMs: 1800000000000, endMs: 1800003600000, workDate: '2027-01-15', dayOffset: 0,updatedAtMs:null },
  serviceRows: [{ lineId: 8, serviceId: 10, employeeId: 5, quantity: 1, price: 12.34, durationMinutes: 60 }],
};
describe('member move revision', () => {
  it('keeps retained terms stable on a time or barber move while revision changes', () => {
    const a = deriveMemberMoveRevision(evidence);
    const b = deriveMemberMoveRevision({ ...evidence, booking: { ...evidence.booking, employeeId: 6 }, serviceRows: [{ ...evidence.serviceRows[0], employeeId: 6 }] });
    expect(a).not.toBeNull();
    expect(b?.serviceTermsFingerprint).toBe(a?.serviceTermsFingerprint);
    expect(b?.sourceRevision).not.toBe(a?.sourceRevision);
  });
  it('detects a price, service, or owner change and rejects unknown terms', () => {
    const a = deriveMemberMoveRevision(evidence);
    const changed = deriveMemberMoveRevision({ ...evidence, serviceRows: [{ ...evidence.serviceRows[0], price: 13.34 }] });
    expect(changed?.serviceTermsFingerprint).not.toBe(a?.serviceTermsFingerprint);
    expect(deriveMemberMoveRevision({ ...evidence, owner: { ...evidence.owner, clientId: 9 } })?.sourceRevision).not.toBe(a?.sourceRevision);
    expect(deriveMemberMoveRevision({ ...evidence, serviceRows: [{ ...evidence.serviceRows[0], durationMinutes: null }] })).toBeNull();
    expect(deriveMemberMoveRevision({ ...evidence, serviceRows: [{ ...evidence.serviceRows[0], employeeId: 99 }] })).toBeNull();
    expect(deriveMemberMoveRevision({ ...evidence, serviceRows: [{ ...evidence.serviceRows[0], price: 0 }] })).toBeNull();
  });
  it('rejects duration mismatch, ambiguous dates, and duplicate lines', () => {
    expect(deriveMemberMoveRevision({ ...evidence, booking: { ...evidence.booking, endMs: evidence.booking.endMs + 60000 } })).toBeNull();
    expect(deriveMemberMoveRevision({ ...evidence, booking: { ...evidence.booking, dayOffset: null } })).toBeNull();
    expect(deriveMemberMoveRevision({ ...evidence, serviceRows: [...evidence.serviceRows, ...evidence.serviceRows] })).toBeNull();
  });
});
