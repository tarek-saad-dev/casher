/**
 * Pure referral program evaluation. No SQL, ledger writes, customer identity
 * lookup or side effects. Callers must use authoritative tenant-scoped facts.
 * This is a simulation foundation, NOT an authorization to award a reward.
 */
import {assertReferralLimits,evaluateReferralLimits,type ReferralLimits,type ReferralBudgetUsage} from './programBudget';

export type RewardUnit = 'CREDIT_MINOR' | 'COINS' | 'VOUCHER_BPS';
export type ReferralRewardRule =
  | { kind: 'PER_REFERRAL'; unit: RewardUnit; amount: number }
  | { kind: 'MONTHLY_TIERS'; unit: 'CREDIT_MINOR' | 'COINS'; tiers: readonly { count: number; total: number }[] };

export type ReferralProgramVersion = {
  programId: string;
  version: number;
  tenantId: string;
  enabled: boolean;
  priority: number;
  startsAtUtc: string | null;
  endsAtUtc: string | null;
  timeZone: string;
  inviteeAudience: 'NEW' | 'INACTIVE' | 'ALL';
  inactiveDays: number;
  referrerSegments: readonly string[];
  inviteeSegments: readonly string[];
  branchIds: readonly number[];
  serviceIds: readonly number[];
  minimumInvoiceMinor: number;
  friendDiscountBps: number;
  reward: ReferralRewardRule;
  limits?: ReferralLimits;
};

export type ReferralEvaluationFacts = {
  tenantId: string;
  occurredAtUtc: string;
  referrerId: number;
  inviteeId: number;
  referrerHasPaidVisit: boolean;
  inviteeHasPaidVisit: boolean;
  inviteeDaysSinceLastPaidVisit: number | null;
  codeActive: boolean;
  alreadyClaimed: boolean;
  branchId: number;
  serviceIds: readonly number[];
  referrerSegments: readonly string[];
  inviteeSegments: readonly string[];
  invoiceMinor: number;
};

const validInteger = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const validKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const validKeys = (values: unknown): values is string[] =>
  Array.isArray(values) && values.length <= 100 && values.every(validKey) && new Set(values).size === values.length;
const validIds = (values: unknown): values is number[] =>
  Array.isArray(values) && values.length <= 100 && values.every(v => validInteger(v, 1, 2147483647)) && new Set(values).size === values.length;

function instant(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) {
    throw new Error('INVALID_REFERRAL_INSTANT');
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== (value.length === 20 ? value.slice(0, -1) + '.000Z' : value)) {
    throw new Error('INVALID_REFERRAL_INSTANT');
  }
  return ms;
}

function formatter(zone: string) {
  if (typeof zone !== 'string' || zone.length > 80) throw new Error('INVALID_REFERRAL_TIME_ZONE');
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', calendar: 'gregory', numberingSystem: 'latn' });
}

/** Calendar-month period in the program's business timezone, not UTC or rolling 30 days. */
export function referralMonthKey(occurredAtUtc: string, timeZone: string): string {
  const parts = formatter(timeZone).formatToParts(new Date(instant(occurredAtUtc)));
  return parts.find(p => p.type === 'year')!.value + '-' + parts.find(p => p.type === 'month')!.value;
}

export function assertReferralProgram(program: ReferralProgramVersion): void {
  if (!program || !validKey(program.programId) || !validKey(program.tenantId) ||
      !validInteger(program.version, 1) || typeof program.enabled !== 'boolean' ||
      !validInteger(program.priority, 0, 100000) ||
      !['NEW', 'INACTIVE', 'ALL'].includes(program.inviteeAudience) ||
      !validInteger(program.inactiveDays, 1, 3650) ||
      !validKeys(program.referrerSegments) || !validKeys(program.inviteeSegments) ||
      !validIds(program.branchIds) || !validIds(program.serviceIds) ||
      !validInteger(program.minimumInvoiceMinor) || !validInteger(program.friendDiscountBps, 0, 9999)) {
    throw new Error('INVALID_REFERRAL_PROGRAM');
  }
  const start = program.startsAtUtc === null ? -Infinity : instant(program.startsAtUtc);
  const end = program.endsAtUtc === null ? Infinity : instant(program.endsAtUtc);
  if (start >= end) throw new Error('INVALID_REFERRAL_WINDOW');
  formatter(program.timeZone);
  const rule = program.reward;
  if (!rule || !['CREDIT_MINOR', 'COINS', 'VOUCHER_BPS'].includes(rule.unit)) throw new Error('INVALID_REFERRAL_REWARD');
  if (rule.kind === 'PER_REFERRAL') {
    if (!validInteger(rule.amount, 1, rule.unit === 'VOUCHER_BPS' ? 9999 : 1000000000)) {
      throw new Error('INVALID_REFERRAL_REWARD');
    }
  } else if (rule.kind === 'MONTHLY_TIERS') {
    if (!['CREDIT_MINOR', 'COINS'].includes(rule.unit) || !Array.isArray(rule.tiers) ||
        !rule.tiers.length || rule.tiers.length > 100) throw new Error('INVALID_REFERRAL_TIERS');
    let count = 0, total = 0;
    for (const tier of rule.tiers) {
      if (!tier || !validInteger(tier.count, count + 1, 100000) ||
          !validInteger(tier.total, total + 1, 1000000000)) throw new Error('INVALID_REFERRAL_TIERS');
      count = tier.count;
      total = tier.total;
    }
  } else throw new Error('INVALID_REFERRAL_REWARD');
  if(program.limits!==undefined)assertReferralLimits(program.limits);
}

function assertFacts(facts: ReferralEvaluationFacts): void {
  if (!facts || !validKey(facts.tenantId) || !validInteger(facts.referrerId, 1, 2147483647) ||
      !validInteger(facts.inviteeId, 1, 2147483647) || !validInteger(facts.branchId, 1, 2147483647) ||
      !validInteger(facts.invoiceMinor, 1) || !validIds(facts.serviceIds) || !facts.serviceIds.length ||
      !validKeys(facts.referrerSegments) || !validKeys(facts.inviteeSegments) ||
      [facts.codeActive, facts.alreadyClaimed, facts.referrerHasPaidVisit, facts.inviteeHasPaidVisit].some(v => typeof v !== 'boolean') ||
      (facts.inviteeDaysSinceLastPaidVisit !== null && !validInteger(facts.inviteeDaysSinceLastPaidVisit)) ||
      (!facts.inviteeHasPaidVisit && facts.inviteeDaysSinceLastPaidVisit !== null)) {
    throw new Error('INVALID_REFERRAL_FACTS');
  }
  instant(facts.occurredAtUtc);
}

/** AND across dimensions, OR within a segment/branch list; every invoice service must be permitted. */
function matches(program: ReferralProgramVersion, facts: ReferralEvaluationFacts): boolean {
  const now = instant(facts.occurredAtUtc);
  return program.tenantId === facts.tenantId && program.enabled &&
    (program.startsAtUtc === null || now >= instant(program.startsAtUtc)) &&
    (program.endsAtUtc === null || now < instant(program.endsAtUtc)) &&
    facts.invoiceMinor >= program.minimumInvoiceMinor &&
    (!program.branchIds.length || program.branchIds.includes(facts.branchId)) &&
    (!program.serviceIds.length || facts.serviceIds.every(id => program.serviceIds.includes(id))) &&
    (!program.referrerSegments.length || program.referrerSegments.some(s => facts.referrerSegments.includes(s))) &&
    (!program.inviteeSegments.length || program.inviteeSegments.some(s => facts.inviteeSegments.includes(s))) &&
    (program.inviteeAudience === 'ALL' ||
      (program.inviteeAudience === 'NEW' && !facts.inviteeHasPaidVisit) ||
      (program.inviteeAudience === 'INACTIVE' && facts.inviteeHasPaidVisit &&
        facts.inviteeDaysSinceLastPaidVisit !== null && facts.inviteeDaysSinceLastPaidVisit >= program.inactiveDays));
}

/** Exactly one winning program in v1. Priority descending, then stable ID ascending. */
export function selectReferralProgram(programs: readonly ReferralProgramVersion[], facts: ReferralEvaluationFacts): ReferralProgramVersion | null {
  assertFacts(facts);
  if (!Array.isArray(programs) || programs.length > 100) throw new Error('INVALID_REFERRAL_PROGRAMS');
  if (!facts.codeActive || !facts.referrerHasPaidVisit || facts.alreadyClaimed || facts.referrerId === facts.inviteeId) return null;
  const candidates: ReferralProgramVersion[] = [];
  const seen = new Set<string>();
  for (const program of programs) {
    assertReferralProgram(program);
    if (!matches(program, facts)) continue;
    if (seen.has(program.programId)) throw new Error('OVERLAPPING_REFERRAL_VERSIONS');
    seen.add(program.programId);
    candidates.push(program);
  }
  return candidates.sort((a,b) => b.priority-a.priority || (a.programId < b.programId ? -1 : a.programId > b.programId ? 1 : 0))[0] ?? null;
}

export type ReferralMonthProgress = {
  tenantId: string;
  referrerId: number;
  programId: string;
  version: number;
  monthKey: string;
  /** Counts and credits must be read from the same locked, deduplicated ledger. */
  qualifyingCount: number;
  alreadyAwarded: number;
};

export function monthlyTierEntitlement(rule: Extract<ReferralRewardRule, {kind:'MONTHLY_TIERS'}>, count: number): number {
  if (!validInteger(count)) throw new Error('INVALID_REFERRAL_COUNT');
  let total = 0;
  for (const tier of rule.tiers) {
    if (tier.count > count) break;
    total = tier.total;
  }
  return total;
}

/** Preview only; issuance requires a unique paid-claim key and a SQL transaction. */
export function simulateReferralReward(program: ReferralProgramVersion, facts: ReferralEvaluationFacts, progress?: ReferralMonthProgress) {
  if (selectReferralProgram([program], facts) === null) return null;
  const rule = program.reward;
  const monthKey = referralMonthKey(facts.occurredAtUtc, program.timeZone);
  if (rule.kind === 'PER_REFERRAL') {
    return { programId: program.programId, version: program.version, monthKey, unit: rule.unit, additionalAward: rule.amount, cumulativeEntitlement: null };
  }
  if (!progress || progress.tenantId !== facts.tenantId || progress.referrerId !== facts.referrerId ||
      progress.programId !== program.programId || progress.version !== program.version || progress.monthKey !== monthKey ||
      !validInteger(progress.qualifyingCount, 0, 999999) || !validInteger(progress.alreadyAwarded) ||
      progress.alreadyAwarded !== monthlyTierEntitlement(rule, progress.qualifyingCount)) {
    throw new Error('INVALID_REFERRAL_PROGRESS');
  }
  const cumulativeEntitlement = monthlyTierEntitlement(rule, progress.qualifyingCount + 1);
  return { programId: program.programId, version: program.version, monthKey, unit: rule.unit,
    additionalAward: cumulativeEntitlement - progress.alreadyAwarded, cumulativeEntitlement };
}

export function permanentReferralPreset(tenantId: string): ReferralProgramVersion {
  return {
    programId: 'permanent-referrals', version: 1, tenantId, enabled: true, priority: 0,
    startsAtUtc: null, endsAtUtc: null, timeZone: 'Africa/Cairo',
    inviteeAudience: 'NEW', inactiveDays: 90, referrerSegments: [], inviteeSegments: [],
    branchIds: [], serviceIds: [], minimumInvoiceMinor: 1, friendDiscountBps: 5000,
    reward: { kind: 'PER_REFERRAL', unit: 'VOUCHER_BPS', amount: 2000 },
  };
}

/** Simulation-only budget gate. Production must derive usage under the same paid-claim transaction. */
export function simulateBudgetedReferral(program:ReferralProgramVersion,facts:ReferralEvaluationFacts,progress?:ReferralMonthProgress,usage?:ReferralBudgetUsage){
  const reward=simulateReferralReward(program,facts,progress);
  if(!reward)return {eligible:false as const,reason:'INELIGIBLE' as const,reward:null};
  const result=evaluateReferralLimits(program,facts,reward.monthKey,reward.additionalAward,usage,
    program.reward.kind==='MONTHLY_TIERS'?progress:undefined);
  return result.allowed?{eligible:true as const,reason:null,reward}:{eligible:false as const,reason:result.reason,reward:null};
}
