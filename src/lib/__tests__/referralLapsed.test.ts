import { describe, expect, it } from 'vitest';
import { countsAsNewInvitee, lapsedCutoff, REFERRAL_NEW_AFTER_MONTHS } from '@/lib/referrals/referralLapsed';

describe('referral: a customer away 5 months counts as new', () => {
  it('uses 5 months', () => {
    expect(REFERRAL_NEW_AFTER_MONTHS).toBe(5);
  });

  it('puts the cutoff 5 calendar months back', () => {
    const cutoff = lapsedCutoff(new Date('2026-12-25T10:00:00Z'));
    expect(cutoff.toISOString().slice(0, 10)).toBe('2026-07-25');
  });

  it('treats a never-paid or lapsed customer as new, and a recent one as not new', () => {
    expect(countsAsNewInvitee(0, 0)).toBe(true);
    expect(countsAsNewInvitee(7, 0)).toBe(true);
    expect(countsAsNewInvitee(7, 1)).toBe(false);
  });
});
