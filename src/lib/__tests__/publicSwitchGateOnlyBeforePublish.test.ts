/**
 * The readiness gate belongs to publishing, not to booking.
 *
 * Publishing is a one-time transition: a branch that is not yet PUBLIC_LIVE may only be put in
 * front of customers when its lifecycle clears it. Once a branch is PUBLIC_LIVE the same switch is
 * a booking control, so turning booking off and back on must never be refused because of readiness
 * items that were settled — implicitly or not — when the branch went live. Otherwise every live
 * branch with a stale readiness item can never re-enable booking.
 */
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('public switch readiness gate', () => {
  const route = read('src/app/api/admin/booking-settings/route.ts');
  const page = read('src/app/admin/queue-booking-settings/page.tsx');

  // Everything below the PATCH handler: the GET only reports readiness, it never gates a write.
  const patch = route.slice(route.indexOf('export async function PATCH'));

  it('applies the readiness gate only to a branch that is not already public', () => {
    expect(patch).toContain('current.lifecycleStatus !== "PUBLIC_LIVE"');
    const guard = patch.indexOf('current.lifecycleStatus !== "PUBLIC_LIVE"');
    const readiness = patch.indexOf('isReadyForPublicLive');
    expect(guard).toBeGreaterThan(-1);
    expect(readiness).toBeGreaterThan(guard);
  });

  it('re-enables booking on an already-public branch without evaluating readiness', () => {
    // The transition (and therefore the gate) sits inside the same not-yet-public branch.
    const guard = patch.indexOf('current.lifecycleStatus !== "PUBLIC_LIVE"');
    const transition = patch.indexOf('transitionBranchLifecycle');
    expect(transition).toBeGreaterThan(guard);
  });

  it('the screen never disables the switch on a branch that is already public', () => {
    expect(page).toContain("const branchAlreadyPublic = bookingBranch?.lifecycleStatus === 'PUBLIC_LIVE';");
    const start = page.indexOf('const switchDisabled');
    const block = page.slice(start, start + 220);
    expect(block).toContain('!branchAlreadyPublic');
    expect(block).toContain('readyForPublicLive');
  });
});
