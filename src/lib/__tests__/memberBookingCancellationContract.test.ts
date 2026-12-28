import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';

describe('member cancellation internal admission contract', () => {
  it('has a server-only admission module for the verified member policy', () => {
    expect(existsSync(path.join(process.cwd(), 'src/lib/booking/memberBookingCancellationGuard.ts'))).toBe(true);
  });
  it('does not expose a member cancellation HTTP endpoint before acceptance', () => {
    expect(existsSync(path.join(process.cwd(), 'src/app/api/public/cut-club/booking/[code]/cancel/route.ts'))).toBe(false);
  });
});
