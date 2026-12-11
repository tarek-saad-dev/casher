import {describe,it,expect} from 'vitest';
import {parseReferralSegment,matchCustomerSegments} from '@/lib/referrals/programSegments';
describe('current referral segment definitions',()=>{
 const facts={paidInvoiceCount:5,paidSpendMinor:100000,loyaltyActive:true,cutClubLinked:false};
 it('matches inclusive thresholds and exact membership facts',()=>{
  expect(matchCustomerSegments(['VISITS_AT_LEAST_5','VISITS_AT_LEAST_6','SPEND_MINOR_AT_LEAST_100000','SPEND_MINOR_AT_LEAST_100001','PAID_CUSTOMER','NO_PAID_VISITS','LOYALTY_ACTIVE','CUT_CLUB_LINKED'],facts)).toEqual(['VISITS_AT_LEAST_5','SPEND_MINOR_AT_LEAST_100000','PAID_CUSTOMER','LOYALTY_ACTIVE']);
 });
 it('rejects undefined and noncanonical thresholds',()=>{
  for(const key of ['VIP','VISITS_AT_LEAST_0','VISITS_AT_LEAST_01','SPEND_MINOR_AT_LEAST_1000000001','VISITS_AT_LEAST_-1'])expect(()=>parseReferralSegment(key)).toThrow('UNSUPPORTED_REFERRAL_SEGMENT');
 });
 it('rejects inconsistent facts and duplicate segment keys',()=>{
  expect(()=>matchCustomerSegments(['PAID_CUSTOMER'],{...facts,paidInvoiceCount:0})).toThrow();
  expect(()=>matchCustomerSegments(['PAID_CUSTOMER','PAID_CUSTOMER'],facts)).toThrow();
 });
});
