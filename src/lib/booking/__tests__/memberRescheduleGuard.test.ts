import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { businessDateTimeToEpochMs } from '@/lib/booking/domain/BusinessDate';
import { evaluateMemberRescheduleGuard, type MemberMoveEvidence } from '../memberRescheduleGuard';

const tenantId = '11111111-1111-4111-8111-111111111111';
const accountId = '22222222-2222-4222-8222-222222222222';
const time = (businessDate: string, clockTimeHhmm: string, calendarDayOffset: 0 | 1 = 0) =>
  businessDateTimeToEpochMs({ businessDate, clockTimeHhmm, calendarDayOffset });
const sourceStart = time('2026-12-28', '18:00');
const targetStart = time('2026-12-28', '00:30', 1);
const now = sourceStart - 90 * 60_000;

function fixture(): MemberMoveEvidence {
  const original = {
    tenantId, clientId: 41, bookingCode: 'BK-ABCDEFG', branchCode: 'GLEEM',
    status: 'confirmed', dateSource: 'canonical', startMs: sourceStart,
    endMs: sourceStart + 30 * 60_000, durationMinutes: 30, serviceTermsFingerprint: 'a'.repeat(64),
    sourceRevision: 'b'.repeat(64), financialEligibility: 'clear',
    linkedReservations: 'clear',
  } as const;
  const target = {
    tenantId, branchCode: 'GLEEM', barberId: 9, workDate: '2026-12-28',
    time: '00:30', dayOffset: 1, startMs: targetStart, endMs: targetStart + 30 * 60_000,
    eligibility: 'confirmed', serviceTermsFingerprint: original.serviceTermsFingerprint,
  } as const;
  return {
    nowMs: now, minimumNoticeMinutes: 30, owner: { tenantId, accountId, clientId: 41, active: true },
    source: original, target, approvedOffer: {
      tenantId, accountId, clientId: 41, bookingCode: original.bookingCode,
      sourceRevision: original.sourceRevision, branchCode: target.branchCode,
      barberId: target.barberId, workDate: target.workDate, time: target.time, dayOffset: target.dayOffset,
      startMs: target.startMs, endMs: target.endMs, serviceTermsFingerprint: target.serviceTermsFingerprint,
      expiresAtMs: now + 60_000,
    },
  };
}

describe('member reschedule fail-closed guard (server evidence only)', () => {
  it('accepts the exact approved same-booking overnight interval', () => {
    const x = fixture();
    expect(evaluateMemberRescheduleGuard(x)).toEqual({ ok: true, startMs: targetStart, endMs: targetStart + 30 * 60_000 });
  });

  it.each([
    ['different tenant', x => { x.owner = { ...x.owner, tenantId: '33333333-3333-4333-8333-333333333333' }; }],
    ['different client', x => { x.source = { ...x.source, clientId: 42 }; }],
    ['inactive account', x => { x.owner = { ...x.owner, active: false }; }],
    ['different account offer', x => { x.approvedOffer = { ...x.approvedOffer, accountId: '44444444-4444-4444-8444-444444444444' }; }],
    ['stale source revision', x => { x.source = { ...x.source, sourceRevision: 'c'.repeat(64) }; }],
    ['stale offer', x => { x.approvedOffer = { ...x.approvedOffer, expiresAtMs: x.nowMs }; }],
    ['unsupported status', x => { x.source = { ...x.source, status: 'arrived' }; }],
    ['other branch', x => { x.target = { ...x.target, branchCode: 'CAMP_CAESAR' }; }],
    ['unknown financial evidence', x => { x.source = { ...x.source, financialEligibility: 'unknown' }; }],
    ['paid evidence', x => { x.source = { ...x.source, financialEligibility: 'blocked' }; }],
    ['linked reservations', x => { x.source = { ...x.source, linkedReservations: 'blocked' }; }],
    ['ambiguous original timestamp', x => { x.source = { ...x.source, dateSource: 'ambiguous' }; }],
    ['changed terms', x => { x.target = { ...x.target, serviceTermsFingerprint: 'd'.repeat(64) }; }],
    ['target not verified', x => { x.target = { ...x.target, eligibility: 'unknown' }; }],
    ['wrong offset', x => { x.target = { ...x.target, dayOffset: 0 }; }],
    ['invalid date', x => { x.target = { ...x.target, workDate: '2026-02-30' }; }],
    ['changed target time', x => { x.target = { ...x.target, startMs: x.target.startMs + 60_000 }; }],
    ['cutoff exactly 30 minutes', x => { x.nowMs = sourceStart - 30 * 60_000; x.approvedOffer = { ...x.approvedOffer, expiresAtMs: x.nowMs + 60_000 }; }],
  ] as [string, (x: MemberMoveEvidence) => void][] )('rejects %s', (_name, mutate) => {
    const x = fixture();
    mutate(x);
    expect(evaluateMemberRescheduleGuard(x).ok).toBe(false);
  });

  it('rejects a fresh preview if the requested target is now inside booking notice', () => {
    const x = fixture();
    x.minimumNoticeMinutes = 500;
    expect(evaluateMemberRescheduleGuard(x).ok).toBe(false);
  });
});
