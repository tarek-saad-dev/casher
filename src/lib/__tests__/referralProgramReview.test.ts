import {describe,it,expect} from 'vitest';
import {classifyReferralReview} from '@/lib/referrals/programReviewPolicy';
const thresholds={minimumClaims:5,reversalRateBps:4000,dailyBurstClaims:4};
describe('referral review signals',()=>{
 it('flags both independently at exact boundaries',()=>{
  expect(classifyReferralReview({grossClaims:5,reversedClaims:2,peakUtcDayClaims:4},thresholds)).toMatchObject({
   signals:['HIGH_REVERSAL_RATE','DAILY_REFERRAL_BURST'],reversalRateBps:4000,reviewOnly:true});
 });
 it('does not label a one-claim refund as a suspicious rate',()=>{
  expect(classifyReferralReview({grossClaims:1,reversedClaims:1,peakUtcDayClaims:1},thresholds).signals).toEqual([]);
 });
 it('compares the exact ratio, not a rounded rate',()=>{
  expect(classifyReferralReview({grossClaims:10001,reversedClaims:4000,peakUtcDayClaims:3},thresholds)).toMatchObject({reversalRateBps:4000,signals:[]});
 });
 it('rejects impossible counts and unbounded or zero thresholds',()=>{
  expect(()=>classifyReferralReview({grossClaims:2,reversedClaims:3,peakUtcDayClaims:1},thresholds)).toThrow('INVALID_REFERRAL_REVIEW_FACTS');
  expect(()=>classifyReferralReview({grossClaims:2,reversedClaims:0,peakUtcDayClaims:1},{...thresholds,reversalRateBps:0})).toThrow('INVALID_REFERRAL_REVIEW_THRESHOLDS');
 });
});
