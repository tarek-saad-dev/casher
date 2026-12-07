import {assertReferralProgram,monthlyTierEntitlement,referralMonthKey,type ReferralMonthProgress,type ReferralProgramVersion} from './programRules';

/** Read-only projection, not eligibility, wallet balance, or spend authorization.
 * Callers must supply an owned immutable program version and deduplicated ledger
 * aggregates. Reversed source claims remain in gross allocation progress. */
export function projectMonthlyChallenge(program:ReferralProgramVersion,progress:ReferralMonthProgress,scope:{tenantId:string;referrerId:number;asOfUtc:string}){
 assertReferralProgram(program);
 if(program.reward.kind!=='MONTHLY_TIERS')throw Error('CHALLENGE_NOT_MONTHLY');
 const monthKey=referralMonthKey(scope.asOfUtc,program.timeZone);
 if(program.tenantId!==scope.tenantId||progress.tenantId!==scope.tenantId||
 !Number.isSafeInteger(scope.referrerId)||scope.referrerId<1||scope.referrerId>2147483647||
 progress.referrerId!==scope.referrerId||progress.programId!==program.programId||
 progress.version!==program.version||progress.monthKey!==monthKey||
 !Number.isSafeInteger(progress.qualifyingCount)||progress.qualifyingCount<0||progress.qualifyingCount>999999||
 !Number.isSafeInteger(progress.alreadyAwarded)||progress.alreadyAwarded!==monthlyTierEntitlement(program.reward,progress.qualifyingCount))
  throw Error('INVALID_REFERRAL_PROGRESS');
 const rule=program.reward;
 const milestones=rule.tiers.map((tier,index)=>({
  count:tier.count,total:tier.total,additional:tier.total-(index?rule.tiers[index-1].total:0),
  reached:progress.qualifyingCount>=tier.count,
 }));
 const next=milestones.find(t=>!t.reached)??null;
 return {programId:program.programId,version:program.version,monthKey,unit:rule.unit,
  qualifyingCount:progress.qualifyingCount,grossAwarded:progress.alreadyAwarded,milestones,
  next:next?{remainingReferrals:next.count-progress.qualifyingCount,additional:next.additional}:null,
  complete:next===null,financiallyEnabled:false as const};
}
