/** Review-only signals, never proof of fraud or a financial decision. */
export type ReferralReviewThresholds={minimumClaims:number;reversalRateBps:number;dailyBurstClaims:number};
export type ReferralReviewFacts={grossClaims:number;reversedClaims:number;peakUtcDayClaims:number};
const valid=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
export function assertReferralReviewThresholds(t:ReferralReviewThresholds){
 if(!t||!valid(t.minimumClaims,2,100000)||!valid(t.reversalRateBps,1,10000)||!valid(t.dailyBurstClaims,2,100000))
  throw Error('INVALID_REFERRAL_REVIEW_THRESHOLDS');
}
export function classifyReferralReview(f:ReferralReviewFacts,t:ReferralReviewThresholds){
 assertReferralReviewThresholds(t);
 if(!f||!valid(f.grossClaims,1,Number.MAX_SAFE_INTEGER)||!valid(f.reversedClaims,0,f.grossClaims)||
 !valid(f.peakUtcDayClaims,1,f.grossClaims))throw Error('INVALID_REFERRAL_REVIEW_FACTS');
 const reversalRateBps=Math.round(f.reversedClaims/f.grossClaims*10000);
 const signals:('HIGH_REVERSAL_RATE'|'DAILY_REFERRAL_BURST')[]=[];
 // Compare exact integer ratios, not the rounded display value.
 if(f.grossClaims>=t.minimumClaims&&BigInt(f.reversedClaims)*BigInt(10000)>=BigInt(f.grossClaims)*BigInt(t.reversalRateBps))
  signals.push('HIGH_REVERSAL_RATE');
 if(f.peakUtcDayClaims>=t.dailyBurstClaims)signals.push('DAILY_REFERRAL_BURST');
 return {...f,reversalRateBps,signals,reviewOnly:true as const};
}
