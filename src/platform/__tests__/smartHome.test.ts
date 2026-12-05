import { describe, expect, it } from 'vitest';
import { getHomeAction, getHomeApps, type HomeJourney } from '../onboarding/smartHome';

const live = { loading: false, stale: false, hasActiveDay: true, hasActiveShift: true };
const all = () => true;
const journey = (overrides: Partial<HomeJourney> = {}): HomeJourney => ({
  steps: [
    { id: 'branch', href: '/setup/branch', label: 'الفرع', title: 'بيانات الفرع', description: 'راجع الفرع', complete: true, count: 1 },
    { id: 'services', href: '/setup/services', label: 'الخدمات', title: 'الخدمات', description: 'راجع الخدمات', complete: true, count: 1 },
    { id: 'team', href: '/setup/team', label: 'الفريق', title: 'الفريق', description: 'راجع الفريق', complete: true, count: 1 },
  ],
  ready: true, completeCount: 4, totalCount: 4, progressPercent: 100, pendingMilestones: [],
  branchName: 'QA branch', tenantName: 'QA salon', ownerLoginName: 'qa-owner',
  bookingInstalled: true, firstSaleStatus: 'pending', firstSaleCount: 0, ...overrides,
});

describe('smart home', () => {
  it('prioritizes missing setup over sales', () => {
    const j = journey();
    j.steps[1].complete = false;
    expect(getHomeAction(j, ['pos'], live, all).href).toBe('/setup/services');
  });
  it.each([{ stale: true }, { loading: true }, { hasActiveDay: false }, { hasActiveShift: false }])('requires current operational state (%o)', change => {
    expect(getHomeAction(journey(), ['pos'], { ...live, ...change }, all).href).toBe('/setup/launch');
  });
  it('does not claim readiness based on progress alone', () => {
    expect(getHomeAction(journey({ ready: false }), ['pos'], live, all).href).toBe('/setup/finish');
  });
  it('offers first sale only for installed and authorized POS', () => {
    expect(getHomeAction(journey(), ['pos'], live, all)).toMatchObject({ title: 'سجّل أول فاتورة حقيقية', href: '/income/pos' });
    expect(getHomeAction(journey(), ['pos','booking'], live, p=>p==='/bookings').href).toBe('/bookings');
    expect(getHomeAction(journey(), [], live, all).href).toBe('/setup/operating');
    expect(getHomeAction(journey({ firstSaleStatus: 'done', firstSaleCount: 1 }), ['pos'], live, all).title).toBe('افتح الكاشير');
  });
  it('does not show uninstalled or unauthorized applications', () => {
    expect(getHomeApps(['pos','booking'], href=>href==='/bookings').map(x=>x.code)).toEqual(['booking']);
  });
});
