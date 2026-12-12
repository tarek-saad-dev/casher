import {assertReferralReviewThresholds,classifyReferralReview,type ReferralReviewThresholds} from './programReviewPolicy';
export function parseReviewThresholds(values:{minimumClaims:unknown;reversalRateBps:unknown;dailyBurstClaims:unknown}):ReferralReviewThresholds{
 const parse=(s:unknown)=>typeof s==='string'&&/^[1-9]\d{0,5}$/.test(s)?Number(s):NaN;
 const t={minimumClaims:parse(values.minimumClaims),reversalRateBps:parse(values.reversalRateBps),dailyBurstClaims:parse(values.dailyBurstClaims)};
 assertReferralReviewThresholds(t);return t;
}
type Flagged=ReturnType<typeof classifyReferralReview>&{referrerId:number};
export type ReferralReviewReport={programId:string;monthKey:string;reviewedReferrers:number;flagged:Flagged[];reviewOnly:true;financiallyEnabled:false};
const count=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
const invalid=():never=>{throw Error('INVALID_REVIEW_RESPONSE');};
export function parseReferralReviewResponse(body:unknown,programId:string,monthKey:string,thresholds:ReferralReviewThresholds):ReferralReviewReport{
 if(!body||typeof body!=='object')return invalid();
 const b=body as {ok?:unknown;review?:ReferralReviewReport};
 const r=b.review;
 if(b.ok!==true||!r||r.programId!==programId||r.monthKey!==monthKey||r.reviewOnly!==true||r.financiallyEnabled!==false||
  !count(r.reviewedReferrers)||r.reviewedReferrers>1000||!Array.isArray(r.flagged)||r.flagged.length>r.reviewedReferrers)return invalid();
 const ids=new Set<number>();
 for(const row of r.flagged){
  if(!row||!count(row.referrerId)||row.referrerId<1||row.referrerId>2147483647||ids.has(row.referrerId)||row.reviewOnly!==true)return invalid();
  ids.add(row.referrerId);
  const expected=classifyReferralReview({grossClaims:row.grossClaims,reversedClaims:row.reversedClaims,peakUtcDayClaims:row.peakUtcDayClaims},thresholds);
  if(!expected.signals.length||row.reversalRateBps!==expected.reversalRateBps||!Array.isArray(row.signals)||row.signals.length!==expected.signals.length||
   expected.signals.some((s,i)=>row.signals[i]!==s))return invalid();
 }
 return r;
}
