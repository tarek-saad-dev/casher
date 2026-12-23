/**
 * Opening cash is an opening-only decision, not a customer-switch gate.
 *
 * A branch that has been trading for weeks cannot retroactively record an opening float, so
 * keeping `biz.opening_cash` on the public gate left every public branch permanently
 * "not ready" for a decision that no longer applies. It stays on the internal go-live
 * checklist; on an already-public branch an undecided float is a warning, never a blocker.
 */
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const svc = () =>
  fs.readFileSync(path.join(process.cwd(), 'src/lib/branch/branchReadinessService.ts'), 'utf8');

describe('opening cash readiness', () => {
  it('is declared as an opening-only key', () => {
    expect(svc()).toContain("const OPENING_ONLY_KEYS = new Set(['biz.opening_cash']);");
  });

  it('is required for the internal go-live gate and never for the public gate', () => {
    const s = svc();
    expect(s).toContain("requiredFor: openingOnly ? ['internal_live'] : ['internal_live', 'public_live'],");
  });

  it('downgrades to a warning on an already-public branch instead of blocking it', () => {
    const s = svc();
    expect(s).toContain("const branchAlreadyPublic = branch.lifecycleStatus === 'PUBLIC_LIVE';");
    expect(s).toContain(': openingOnly && branchAlreadyPublic');
    expect(s).toContain('opening-only decision: the branch is already public');
  });
});
