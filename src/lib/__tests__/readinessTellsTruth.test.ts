/**
 * Readiness must separate "blocks going public" from "smoke-stage condition a live branch can never meet".
 */
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const svc = () => fs.readFileSync(path.join(process.cwd(), 'src/lib/branch/branchReadinessService.ts'), 'utf8');
const route = () => fs.readFileSync(path.join(process.cwd(), 'src/app/api/admin/booking-settings/route.ts'), 'utf8');

describe('branch readiness', () => {
  it('exposes the blockers that actually stop a branch going public', () => {
    const s = svc();
    expect(s).toContain('publicLiveBlockers');
    expect(s).toContain("publicLiveBlockers: blockers.filter((b) => b.requiredFor.includes('public_live')),");
  });

  it('the settings screen reads the public-live blockers, not the smoke ones', () => {
    const r = route();
    expect(r).toContain('readiness?.publicLiveBlockers');
    expect(r).not.toContain('readiness?.blockers.slice(0, 3)');
  });
});
