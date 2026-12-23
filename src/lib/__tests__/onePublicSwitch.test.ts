/**
 * One switch for the owner: «الحجز متاح للعملاء» enables booking and publishes the branch, but only
 * when the branch's own lifecycle state says it may be public.
 */
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('one public switch', () => {
  const route = read('src/app/api/admin/booking-settings/route.ts');
  const page = read('src/app/admin/queue-booking-settings/page.tsx');

  it('publishes through the lifecycle transition, not by writing the flag directly', () => {
    expect(route).toContain('transitionBranchLifecycle');
    expect(route).toContain('PUBLIC_LIVE');
    expect(route).not.toContain('PublicBookingEnabled = 1');
  });

  it('refuses to publish a branch its lifecycle has not cleared', () => {
    expect(route).toContain('evaluateBranchReadiness');
    expect(route).toContain('isReadyForPublicLive');
    expect(route).toContain('الفرع مش جاهز للنشر للعملاء بعد');
  });

  it('the screen offers one switch and disables it with a reason', () => {
    expect(page).toContain('الحجز متاح للعملاء');
    expect(page).not.toContain('السماح باستقبال الحجوزات');
    expect(page).toContain('switchDisabled');
    expect(page).toContain('readyForPublicLive');
  });
});
