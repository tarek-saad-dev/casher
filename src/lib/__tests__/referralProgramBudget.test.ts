import {describe,it,expect} from 'vitest';
import {permanentReferralPreset,simulateBudgetedReferral,type ReferralProgramVersion,type ReferralEvaluationFacts,type ReferralMonthProgress} from '@/lib/referrals/programRules';
import {assertReferralLimits,type ReferralBudgetUsage,type ReferralLimits} from '@/lib/referrals/programBudget';
const limits:ReferralLimits={maxProgramClaims:100,maxReferrerMonthClaims:3,maxProgramRewardUnits:10000,maxReferrerMonthRewardUnits:7500};
const program:ReferralProgramVersion={...permanentReferralPreset('cut'),programId:'challenge',limits,reward:{kind:'MONTHLY_TIERS',unit:'CREDIT_MINOR',tiers:[{count:1,total:2000},{count:2,total:4500},{count:3,total:7500}]}};
const facts:ReferralEvaluationFacts={tenantId:'cut',occurredAtUtc:'2026-12-15T10:00:00Z',referrerId:1,inviteeId:2,referrerHasPaidVisit:true,inviteeHasPaidVisit:false,inviteeDaysSinceLastPaidVisit:null,codeActive:true,alreadyClaimed:false,branchId:1,serviceIds:[9],referrerSegments:[],inviteeSegments:[],invoiceMinor:40000};
const progress:ReferralMonthProgress={tenantId:'cut',programId:'challenge',version:1,referrerId:1,monthKey:'2026-12',qualifyingCount:2,alreadyAwarded:4500};
const usage:ReferralBudgetUsage={tenantId:'cut',programId:'challenge',referrerId:1,monthKey:'2026-12',unit:'CREDIT_MINOR',programClaims:10,referrerMonthClaims:2,programRewardUnits:7000,referrerMonthRewardUnits:4500};
describe('versioned referral budget simulation',()=>{
 it('allows exact remaining budget, awards only the incremental 30 EGP',()=>{
  expect(simulateBudgetedReferral(program,facts,progress,usage)).toMatchObject({eligible:true,reward:{additionalAward:3000,cumulativeEntitlement:7500}});
 });
 it.each([
  [{programClaims:100},'PROGRAM_CLAIM_LIMIT'],
  [{referrerMonthClaims:3},'REFERRER_MONTH_CLAIM_LIMIT'],
  [{programRewardUnits:7001},'PROGRAM_REWARD_BUDGET'],
  [{referrerMonthRewardUnits:4501},'REFERRER_MONTH_REWARD_LIMIT'],
 ] as const)('rejects whole claim rather than clipping a milestone: %o',(over,reason)=>{
  expect(simulateBudgetedReferral(program,facts,progress,{...usage,...over})).toEqual({eligible:false,reason,reward:null});
 });
 it('fails closed with missing, wrong period or incomplete historical usage',()=>{
  expect(()=>simulateBudgetedReferral(program,facts,progress)).toThrow('INVALID_REFERRAL_BUDGET_USAGE');
  for(const over of [{monthKey:'2026-11'},{tenantId:'foreign'},{referrerId:2},{programId:'other'},{unit:'COINS'},{referrerMonthClaims:1},{referrerMonthRewardUnits:4400}]){
   expect(()=>simulateBudgetedReferral(program,facts,progress,{...usage,...over} as ReferralBudgetUsage)).toThrow('INVALID_REFERRAL_BUDGET_USAGE');
  }
 });
 it('counts a voucher as one issuance, not a sum of percentages',()=>{
  const p={...permanentReferralPreset('cut'),limits:{...limits,maxProgramRewardUnits:2,maxReferrerMonthRewardUnits:null}};
  const u:ReferralBudgetUsage={...usage,programId:p.programId,unit:'VOUCHER_COUNT',programRewardUnits:1,referrerMonthRewardUnits:0};
  expect(simulateBudgetedReferral(p,facts,undefined,u).eligible).toBe(true);
  expect(simulateBudgetedReferral(p,facts,undefined,{...u,programRewardUnits:2}).reason).toBe('PROGRAM_REWARD_BUDGET');
 });
 it('preserves uncapped legacy programs and rejects unknown or invalid caps',()=>{
  expect(simulateBudgetedReferral(permanentReferralPreset('cut'),facts).eligible).toBe(true);
  for(const bad of [{...limits,maxProgramClaims:-1},{...limits,maxProgramClaims:1.5},{...limits,tenantId:'x'},null]){
   expect(()=>assertReferralLimits(bad as ReferralLimits)).toThrow('INVALID_REFERRAL_LIMITS');
  }
 });
 it('does not reset global usage on new version and does not grant a partial reward',()=>{
  expect(simulateBudgetedReferral({...program,version:2},facts,{...progress,version:2},{...usage,programRewardUnits:9999}).reason).toBe('PROGRAM_REWARD_BUDGET');
 });
 it('zero cap blocks new claims; zero marginal reward does not consume reward budget',()=>{
  expect(simulateBudgetedReferral({...program,limits:{...limits,maxProgramClaims:0}},facts,progress,usage).reason).toBe('PROGRAM_CLAIM_LIMIT');
  const capped={...program,limits:{...limits,maxReferrerMonthClaims:null,maxProgramRewardUnits:7500}};
  expect(simulateBudgetedReferral(capped,facts,{...progress,qualifyingCount:3,alreadyAwarded:7500},{...usage,referrerMonthClaims:3,programRewardUnits:7500,referrerMonthRewardUnits:7500})).toMatchObject({eligible:true,reward:{additionalAward:0}});
 });
});
