import type {ReferralProgramVersion,ReferralEvaluationFacts,ReferralMonthProgress,RewardUnit} from './programRules';

export type BudgetUnit='CREDIT_MINOR'|'COINS'|'VOUCHER_COUNT';
export type ReferralLimits={
 maxProgramClaims:number|null;
 maxReferrerMonthClaims:number|null;
 maxProgramRewardUnits:number|null;
 maxReferrerMonthRewardUnits:number|null;
};
export type ReferralBudgetUsage={
 tenantId:string;programId:string;referrerId:number;monthKey:string;unit:BudgetUnit;
 /** Gross issued usage across ALL revisions of this program. Never subtract refunds implicitly. */
 programClaims:number;referrerMonthClaims:number;programRewardUnits:number;referrerMonthRewardUnits:number;
};
export type LimitReason='PROGRAM_CLAIM_LIMIT'|'REFERRER_MONTH_CLAIM_LIMIT'|'PROGRAM_REWARD_BUDGET'|'REFERRER_MONTH_REWARD_LIMIT';
const fields=['maxProgramClaims','maxReferrerMonthClaims','maxProgramRewardUnits','maxReferrerMonthRewardUnits'] as const;
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
export function budgetUnit(unit:RewardUnit):BudgetUnit{return unit==='VOUCHER_BPS'?'VOUCHER_COUNT':unit;}
export function assertReferralLimits(limits:ReferralLimits):void{
 if(!limits||typeof limits!=='object'||Array.isArray(limits)||Object.keys(limits).length!==fields.length||
   fields.some(k=>!Object.prototype.hasOwnProperty.call(limits,k)||limits[k]!==null&&(!count(limits[k])||limits[k]!>1000000000))){
   throw Error('INVALID_REFERRAL_LIMITS');
 }
}
/** Budget quantities are piasters, coins, or number of issued vouchers, never summed percentages. */
export function evaluateReferralLimits(program:ReferralProgramVersion,facts:ReferralEvaluationFacts,monthKey:string,
 award:number,usage?:ReferralBudgetUsage,progress?:ReferralMonthProgress):{allowed:true}|{allowed:false;reason:LimitReason}{
 const limits=program.limits;
 if(limits===undefined)return {allowed:true};
 assertReferralLimits(limits);
 if(fields.every(k=>limits[k]===null))return {allowed:true};
 const unit=budgetUnit(program.reward.unit);
 if(!usage||usage.tenantId!==program.tenantId||usage.tenantId!==facts.tenantId||usage.programId!==program.programId||
   usage.referrerId!==facts.referrerId||usage.monthKey!==monthKey||usage.unit!==unit||
   ![usage.programClaims,usage.referrerMonthClaims,usage.programRewardUnits,usage.referrerMonthRewardUnits,award].every(count)||
   usage.referrerMonthClaims>usage.programClaims||usage.referrerMonthRewardUnits>usage.programRewardUnits||
   (unit==='VOUCHER_COUNT'&&(usage.programRewardUnits>usage.programClaims||usage.referrerMonthRewardUnits>usage.referrerMonthClaims))||
   (progress&&(usage.referrerMonthClaims<progress.qualifyingCount||usage.referrerMonthRewardUnits<progress.alreadyAwarded))){
   throw Error('INVALID_REFERRAL_BUDGET_USAGE');
 }
 const charge=unit==='VOUCHER_COUNT'?Number(award>0):award;
 // Subtraction avoids integer overflow. Zero-charge referrals may qualify even when a reward cap is exhausted.
 const exceeds=(cap:number|null,used:number,delta:number)=>cap!==null&&delta>0&&delta>cap-used;
 if(exceeds(limits.maxProgramClaims,usage.programClaims,1))return {allowed:false,reason:'PROGRAM_CLAIM_LIMIT'};
 if(exceeds(limits.maxReferrerMonthClaims,usage.referrerMonthClaims,1))return {allowed:false,reason:'REFERRER_MONTH_CLAIM_LIMIT'};
 if(exceeds(limits.maxProgramRewardUnits,usage.programRewardUnits,charge))return {allowed:false,reason:'PROGRAM_REWARD_BUDGET'};
 if(exceeds(limits.maxReferrerMonthRewardUnits,usage.referrerMonthRewardUnits,charge))return {allowed:false,reason:'REFERRER_MONTH_REWARD_LIMIT'};
 return {allowed:true};
}
