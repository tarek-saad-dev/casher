import type { SubscriptionEvaluation } from './types';

const dayMs = 86400000;
const titles: Record<SubscriptionEvaluation['reason'], string> = {
  TRIAL_VALID:'التجربة المجانية سارية', TRIAL_EXPIRED:'انتهت الفترة التجريبية',
  ACTIVE:'الاشتراك نشط', PAST_DUE_IN_GRACE:'متأخر السداد — الخدمة ما زالت متاحة',
  PAST_DUE_GRACE_EXCEEDED:'انتهت مهلة السداد', SUSPENDED:'الاشتراك موقوف',
  CANCELLED_UNTIL_PERIOD_END:'الاشتراك ملغي — الخدمة متاحة مؤقتًا',
  CANCELLED:'الاشتراك ملغي', NO_SUBSCRIPTION:'لا يوجد اشتراك', PLAN_NOT_FOUND:'خطة الاشتراك غير متاحة',
};

export function describeBillingWorkspace(access: SubscriptionEvaluation, evaluatedAt: string, trialStartedAt: string | null) {
  const now = Date.parse(evaluatedAt);
  const ends = Date.parse(access.accessEndsAt ?? '');
  const started = Date.parse(trialStartedAt ?? '');
  const trial = access.reason === 'TRIAL_VALID' || access.reason === 'TRIAL_EXPIRED';
  // Only count down a policy-enforced deadline. Active grandfathered or paid rows
  // are not auto-expired by the existing V1 lifecycle.
  const bounded = trial || access.reason === 'PAST_DUE_IN_GRACE' || access.reason === 'CANCELLED_UNTIL_PERIOD_END';
  const remainingDays = bounded && Number.isFinite(ends) && Number.isFinite(now)
    ? Math.max(0, Math.ceil((ends-now)/dayMs)) : null;
  const trialProgress = trial && Number.isFinite(started) && Number.isFinite(ends) && Number.isFinite(now) && ends>started
    ? Math.round(Math.min(1,Math.max(0,(now-started)/(ends-started)))*100) : null;
  return {
    title: titles[access.reason], tone: !access.allowed ? 'blocked' : access.warning ? 'warning' : 'allowed',
    remainingDays, trialProgress, mayManageApps: access.allowed,
  } as const;
}
