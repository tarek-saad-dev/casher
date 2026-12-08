import {describe,it,expect} from 'vitest';
import {parseReviewThresholds,parseReferralReviewResponse} from '@/lib/referrals/programReviewContract';
const id='program',month='2026-12',t={minimumClaims:2,reversalRateBps:4000,dailyBurstClaims:3};
const row={referrerId:210,grossClaims:3,reversedClaims:0,peakUtcDayClaims:3,reversalRateBps:0,signals:['DAILY_REFERRAL_BURST'],reviewOnly:true};
const report={programId:id,monthKey:month,reviewedReferrers:1,flagged:[row],reviewOnly:true,financiallyEnabled:false};
const parse=(r:unknown)=>parseReferralReviewResponse({ok:true,review:r},id,month,t);
describe('review-only report boundary',()=>{
 it('requires explicit bounded integer inputs',()=>{expect(parseReviewThresholds({minimumClaims:'2',reversalRateBps:'4000',dailyBurstClaims:'3'})).toEqual(t);
  for(const value of ['','0','1.5','2e1','100001',' 3'])expect(()=>parseReviewThresholds({minimumClaims:value,reversalRateBps:'4000',dailyBurstClaims:'3'})).toThrow();});
 it('accepts only a verified review-only cohort',()=>expect(parse(report)).toEqual(report));
 it.each([{...report,programId:'other'},{...report,financiallyEnabled:true},{...report,reviewedReferrers:0},{...report,flagged:[{...row,signals:['HIGH_REVERSAL_RATE']}]},{...report,flagged:[{...row,reversalRateBps:1}]}])('rejects inconsistent review evidence',r=>expect(()=>parse(r)).toThrow());
});
