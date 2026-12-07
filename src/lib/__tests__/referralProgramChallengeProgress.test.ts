import {describe,it,expect} from 'vitest';
import {projectMonthlyChallenge} from '@/lib/referrals/programChallengeProgress';
import {permanentReferralPreset,type ReferralProgramVersion,type ReferralMonthProgress} from '@/lib/referrals/programRules';
const program:ReferralProgramVersion={...permanentReferralPreset('cut'),programId:'monthly',reward:{kind:'MONTHLY_TIERS',unit:'CREDIT_MINOR',tiers:[{count:1,total:2000},{count:2,total:4500},{count:3,total:7500}]}};
const scope={tenantId:'cut',referrerId:42,asOfUtc:'2026-12-15T10:00:00Z'};
const progress:ReferralMonthProgress={tenantId:'cut',referrerId:42,programId:'monthly',version:1,monthKey:'2026-12',qualifyingCount:0,alreadyAwarded:0};
describe('monthly challenge projection — read only',()=>{
 it.each([[0,0,1,2000],[1,2000,1,2500],[2,4500,1,3000]])('computes next tier from ledger at count %i',(qualifyingCount,alreadyAwarded,remainingReferrals,additional)=>{
  const result=projectMonthlyChallenge(program,{...progress,qualifyingCount,alreadyAwarded},scope);
  expect(result).toMatchObject({grossAwarded:alreadyAwarded,unit:'CREDIT_MINOR',next:{remainingReferrals,additional},complete:false,financiallyEnabled:false});
  expect(result.milestones.map(t=>t.reached)).toEqual([1,2,3].map(n=>n<=qualifyingCount));
 });
 it('shows complete without inventing an award after the last tier',()=>{
  expect(projectMonthlyChallenge(program,{...progress,qualifyingCount:4,alreadyAwarded:7500},scope)).toMatchObject({complete:true,next:null,grossAwarded:7500});
 });
 it('does not confuse coins with piasters; supports nonconsecutive milestones',()=>{
  const coins:ReferralProgramVersion={...program,reward:{kind:'MONTHLY_TIERS',unit:'COINS',tiers:[{count:2,total:20},{count:5,total:75}]}};
  expect(projectMonthlyChallenge(coins,{...progress,qualifyingCount:3,alreadyAwarded:20},scope)).toMatchObject({unit:'COINS',next:{remainingReferrals:2,additional:55},grossAwarded:20});
 });
 it('rejects owner, tenant, version, month and inconsistent allocation totals',()=>{
  for(const delta of [{referrerId:43},{tenantId:'foreign'},{version:2},{monthKey:'2026-11'},{alreadyAwarded:1},{qualifyingCount:-1}]){
   expect(()=>projectMonthlyChallenge(program,{...progress,...delta},scope)).toThrow('INVALID_REFERRAL_PROGRESS');
  }
  expect(()=>projectMonthlyChallenge(program,progress,{...scope,asOfUtc:'2026-12-31T22:00:00Z'})).toThrow('INVALID_REFERRAL_PROGRESS');
  expect(()=>projectMonthlyChallenge(permanentReferralPreset('cut'),progress,scope)).toThrow('CHALLENGE_NOT_MONTHLY');
 });
});
