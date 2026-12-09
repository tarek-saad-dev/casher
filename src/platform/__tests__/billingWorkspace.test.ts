import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { describeBillingWorkspace } from '../commercial/billingWorkspace';
import { evaluateSubscription } from '../commercial/subscriptionLifecycle';
import type { TenantSubscriptionRecord } from '../commercial/types';

const now = new Date('2026-12-03T12:00:00Z');
const started = new Date('2026-12-01T12:00:00Z');
const end = new Date('2026-12-15T12:00:00Z');
const sub:TenantSubscriptionRecord={tenantId:'qa',planCode:'starter',status:'trial',origin:'onboarding',trialStartedAt:started,trialEndsAt:end,currentPeriodEndsAt:null,pastDueSince:null,suspendedAt:null,cancelledAt:null,revision:1};
const plan={pastDueGraceDays:7};
const view=(changes:Partial<TenantSubscriptionRecord>={},at=now)=>describeBillingWorkspace(evaluateSubscription({...sub,...changes},plan,at),at.toISOString(),started.toISOString());
describe('billing workspace',()=>{
  it('uses real trial dates and actual remaining days',()=>{
    expect(view()).toMatchObject({title:'التجربة المجانية سارية',tone:'allowed',remainingDays:12,trialProgress:14,mayManageApps:true});
  });
  it('blocks management exactly at trial expiry even while the persisted status stays trial',()=>{
    expect(view({},end)).toMatchObject({title:'انتهت الفترة التجريبية',tone:'blocked',remainingDays:0,trialProgress:100,mayManageApps:false});
  });
  it('shows grace and cancelled paid-period access from the established policy',()=>{
    expect(view({status:'past_due',pastDueSince:started})).toMatchObject({tone:'warning',remainingDays:5,mayManageApps:true});
    expect(view({status:'past_due',pastDueSince:started},new Date('2026-12-08T12:00:00Z'))).toMatchObject({tone:'blocked',mayManageApps:false});
    expect(view({status:'cancelled',currentPeriodEndsAt:end})).toMatchObject({tone:'warning',remainingDays:12,mayManageApps:true});
    expect(view({status:'cancelled',currentPeriodEndsAt:end},end)).toMatchObject({tone:'blocked',mayManageApps:false});
  });
  it('never invents a countdown or expiry for active subscriptions under existing V1 rules',()=>{
    expect(view({status:'active',currentPeriodEndsAt:started})).toMatchObject({tone:'allowed',remainingDays:null,trialProgress:null,mayManageApps:true});
    expect(view({status:'active',currentPeriodEndsAt:null})).toMatchObject({tone:'allowed',remainingDays:null});
  });
  it('handles missing plan and suspended access',()=>{
    expect(view({status:'suspended'}).mayManageApps).toBe(false);
    expect(describeBillingWorkspace(evaluateSubscription(sub,null,now),now.toISOString(),started.toISOString()).mayManageApps).toBe(false);
  });
  it('keeps old plan requests closed and uses authoritative tenant for reads',()=>{
    const route=readFileSync('src/app/api/tenant/billing/route.ts','utf8');
    expect(route).toContain('evaluateSubscription(subscription, plan, now)');
    expect(route).toContain('getTenantInstalledAppsForGate(auth.tenantId)');
    expect(route).toContain("paymentMode: 'no_checkout'");
    expect(route).toContain('LEGACY_PLAN_REQUESTS_CLOSED');
    expect(route).not.toContain('changeTenantPlan');
  });
});
