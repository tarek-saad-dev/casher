import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

describe('CUT CLUB signed upcoming booking contract', () => {
  it('has an isolated member-session BFF read route and exact-owner reader scope', () => {
    const route = path.resolve(process.cwd(), 'src/app/api/public/cut-club/booking/upcoming/route.ts');
    expect(existsSync(route)).toBe(true);
    const source = readFileSync(route, 'utf8');
    expect(source).toContain('secureBffKey');
    expect(source).toContain('getCutClubSession');
    expect(source).toContain('memberClientId');
  });
});
