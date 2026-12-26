import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { normalizeInviteReferralCode } from '@/lib/booking/publicBookingCreate';
import { readFileSync } from 'node:fs';

describe('invite referral code on a website booking', () => {
  it('accepts only the CUT code shape the POS accepts', () => {
    expect(normalizeInviteReferralCode('cut-0123456789abcdef01234567')).toBe('CUT-0123456789ABCDEF01234567');
    expect(normalizeInviteReferralCode(' CUT-0123456789ABCDEF01234567 ')).toBe('CUT-0123456789ABCDEF01234567');
    for (const bad of ['', 'AHMED', 'CUT-123', "CUT-0123456789ABCDEF0123456Z", 42, null, undefined, 'x'.repeat(60)])
      expect(normalizeInviteReferralCode(bad)).toBeNull();
  });
  it('saves the code only when the customer has none, and never overwrites how they heard about us', () => {
    const src = readFileSync('src/lib/booking/publicBookingCreate.ts', 'utf8');
    expect(src).toMatch(/AND \(ReferralCode IS NULL OR LTRIM\(RTRIM\(ReferralCode\)\) = N''\)/);
    expect(src).toMatch(/CASE WHEN CameFrom IS NULL OR LTRIM\(RTRIM\(CameFrom\)\) = N''\s+THEN N'referral_code' ELSE CameFrom END/);
    expect(readFileSync('src/app/api/public/booking/create/route.ts', 'utf8')).toContain("referralCode: typeof body.referralCode === 'string'");
  });
});
