import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { POINTS_EXPIRY_DAYS, splitPointsByAge, visitedInWindowSql } from '@/lib/cut-club/memberReviewPoints';
import { CUT_CLUB_AREAS, isAreaActive } from '@/components/cut-club/CutClubSubNav';

const root = process.cwd();

describe('CUT CLUB member review points split', () => {
  it('uses the 90-day window Tarek set', () => {
    expect(POINTS_EXPIRY_DAYS).toBe(90);
  });
  it('keeps recent points valid and marks the rest as expiring', () => {
    expect(splitPointsByAge(120, 40)).toEqual({ balance: 120, valid: 40, expiring: 80 });
  });
  it('never marks more valid points than the balance', () => {
    expect(splitPointsByAge(30, 200)).toEqual({ balance: 30, valid: 30, expiring: 0 });
  });
  it('keeps the whole balance when the customer visited inside the window (Tarek 2026-12-30)', () => {
    expect(splitPointsByAge(500, 40, true)).toEqual({ balance: 500, valid: 500, expiring: 0 });
    expect(splitPointsByAge(500, 40, 1)).toEqual({ balance: 500, valid: 500, expiring: 0 });
    expect(splitPointsByAge(500, 40, 0)).toEqual({ balance: 500, valid: 40, expiring: 460 });
  });
  it('builds the visit check from the wallet alias and window', () => {
    const q = visitedInWindowSql(90, 'cl');
    expect(q).toContain('cl.LastVisitDate>=DATEADD(DAY,-90,GETDATE())');
    expect(q).toContain("lv.MovementType=N'EARN_SALE'");
    expect(() => visitedInWindowSql(90, 'cl;drop')).toThrow();
    expect(() => visitedInWindowSql(0, 'cl')).toThrow();
  });
  it('treats missing or negative numbers as zero', () => {
    expect(splitPointsByAge(null, null)).toEqual({ balance: 0, valid: 0, expiring: 0 });
    expect(splitPointsByAge(50, -10)).toEqual({ balance: 50, valid: 0, expiring: 50 });
  });
});

describe('CUT CLUB admin hub navigation', () => {
  const area = (href: string) => CUT_CLUB_AREAS.find((a) => a.href === href)!;
  it('puts every live CUT CLUB admin page under /admin/cut-club', () => {
    for (const a of CUT_CLUB_AREAS) expect(a.href.startsWith('/admin/cut-club')).toBe(true);
  });
  it('marks only the hub active on the hub itself', () => {
    expect(isAreaActive('/admin/cut-club', area('/admin/cut-club'))).toBe(true);
    expect(isAreaActive('/admin/cut-club/points', area('/admin/cut-club'))).toBe(false);
  });
  it('groups member support with members and customer rewards with the store', () => {
    expect(isAreaActive('/admin/cut-club/member-support', area('/admin/cut-club/member-review'))).toBe(true);
    expect(isAreaActive('/admin/cut-club/inventory', area('/admin/cut-club/store'))).toBe(true);
  });
  it('keeps the old addresses working through redirects', () => {
    const config = readFileSync(path.join(root, 'next.config.ts'), 'utf8');
    expect(config).toContain("source: '/admin/loyalty', destination: '/admin/cut-club/points'");
    expect(config).toContain("source: '/admin/offers/booking', destination: '/admin/cut-club/offers'");
  });
  it('moved the points and booking offers pages under the CUT CLUB route', () => {
    expect(() => readFileSync(path.join(root, 'src/app/admin/cut-club/points/page.tsx'))).not.toThrow();
    expect(() => readFileSync(path.join(root, 'src/app/admin/cut-club/offers/page.tsx'))).not.toThrow();
  });
});
