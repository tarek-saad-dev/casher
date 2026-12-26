import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { toLocalEgyptMobile, storedEgyptMobileVariants } from '@/lib/phone/egyptMobile';
import { normalizePublicBookingPhone, bindMobileVariants } from '@/lib/publicBookingHelpers';

describe('one profile per number: Egyptian mobiles are stored as 01…', () => {
  it.each([
    ['01012345678', '01012345678'],
    ['201012345678', '01012345678'],
    ['+201012345678', '01012345678'],
    ['+20 101 234 5678', '01012345678'],
    ['00201012345678', '01012345678'],
    ['2001012345678', '01012345678'],
    ['1012345678', '01012345678'],
    ['٠١٠١٢٣٤٥٦٧٨', '01012345678'],
    ['+201512345678', '01512345678'],
  ])('%s -> %s', (raw, local) => {
    expect(toLocalEgyptMobile(raw)).toBe(local);
    expect(normalizePublicBookingPhone(raw)).toBe(local);
  });

  it('leaves numbers that are not Egyptian mobiles alone', () => {
    expect(toLocalEgyptMobile('0101234567')).toBeNull();
    expect(toLocalEgyptMobile('201312345678')).toBeNull();
    expect(normalizePublicBookingPhone('0223456789')).toBe('0223456789');
    expect(normalizePublicBookingPhone('+966501234567')).toBe('+966501234567');
  });

  it('looks up older spellings but prefers the 01… profile', () => {
    expect(storedEgyptMobileVariants('01012345678')).toEqual(
      expect.arrayContaining(['01012345678', '201012345678', '+201012345678', '00201012345678']),
    );
    const inputs: Array<[string, unknown]> = [];
    const req = { input: (n: string, _t: unknown, v: unknown) => { inputs.push([n, v]); return req; } };
    const mv = bindMobileVariants(req as never, '01012345678');
    expect(inputs[0]).toEqual(['mobileV0', '01012345678']);
    expect(mv.where).toMatch(/^Mobile IN \(@mobileV0, @mobileV1/);
    expect(mv.orderBy).toBe('CASE WHEN Mobile = @mobileV0 THEN 0 ELSE 1 END, ClientID');
  });
});
