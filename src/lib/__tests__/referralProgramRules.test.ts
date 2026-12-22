import { describe, expect, it } from 'vitest';
import {
  assertReferralProgram, permanentReferralPreset, referralMonthKey, selectReferralProgram,
  simulateReferralReward, type ReferralEvaluationFacts, type ReferralProgramVersion,
  type ReferralMonthProgress,
} from '@/lib/referrals/programRules';

const base = permanentReferralPreset('cut');
const facts: ReferralEvaluationFacts = {
  tenantId:'cut', occurredAtUtc:'2026-12-15T10:00:00Z', referrerId:1, inviteeId:2,
  referrerHasPaidVisit:true, inviteeHasPaidVisit:false, inviteeDaysSinceLastPaidVisit:null,
  codeActive:true, alreadyClaimed:false, branchId:1, serviceIds:[7],
  referrerSegments:['VIP'], inviteeSegments:['STUDENT'], invoiceMinor:40000,
};
const challenge: ReferralProgramVersion = {
  ...base, programId:'monthly', priority:100, startsAtUtc:'2026-11-30T22:00:00Z',
  endsAtUtc:'2026-12-31T22:00:00Z', reward:{kind:'MONTHLY_TIERS',unit:'CREDIT_MINOR',
    tiers:[{count:1,total:2000},{count:2,total:4500},{count:3,total:7500}]},
};
const progress: ReferralMonthProgress = {
  tenantId:'cut', referrerId:1, programId:'monthly',version:1,monthKey:'2026-12',
  qualifyingCount:0,alreadyAwarded:0,
};

describe('dynamic referral program foundation (simulation only)', () => {
  it('preserves the original 50/20 as a preset', () => {
    expect(base.friendDiscountBps).toBe(5000);
    expect(simulateReferralReward(base,facts)).toMatchObject({unit:'VOUCHER_BPS',additionalAward:2000});
  });
  it.each([[0,0,2000,2000],[1,2000,2500,4500],[2,4500,3000,7500],[3,7500,0,7500]])(
    'credits only the next cumulative tier difference, count %i', (qualifyingCount,alreadyAwarded,additionalAward,cumulativeEntitlement) => {
      expect(simulateReferralReward(challenge,facts,{...progress,qualifyingCount,alreadyAwarded}))
        .toMatchObject({additionalAward,cumulativeEntitlement});
    },
  );
  it('uses Cairo calendar boundaries rather than UTC or rolling days', () => {
    expect(referralMonthKey('2026-12-31T21:59:59Z','Africa/Cairo')).toBe('2026-12');
    expect(referralMonthKey('2026-12-31T22:00:00Z','Africa/Cairo')).toBe('2027-01');
    expect(selectReferralProgram([challenge,base],{...facts,occurredAtUtc:challenge.endsAtUtc!})).toEqual(base);
    expect(()=>simulateReferralReward(challenge,facts,{...progress,monthKey:'2026-11'})).toThrow('INVALID_REFERRAL_PROGRESS');
  });
  it('honors exclusive priority and stable tie breaks', () => {
    expect(selectReferralProgram([base,challenge],facts)).toEqual(challenge);
    expect(selectReferralProgram([challenge,{...challenge,programId:'aaa'}],facts)?.programId).toBe('aaa');
    expect(()=>selectReferralProgram([challenge,{...challenge,version:2}],facts)).toThrow('OVERLAPPING_REFERRAL_VERSIONS');
  });
  it('requires matching segment, branch, all services and minimum invoice', () => {
    const targeted={...challenge,referrerSegments:['VIP','GOLD'],inviteeSegments:['STUDENT'],branchIds:[1],serviceIds:[7],minimumInvoiceMinor:40000};
    expect(selectReferralProgram([targeted],facts)).toEqual(targeted);
    for(const override of [{referrerSegments:[]},{inviteeSegments:[]},{branchId:2},{serviceIds:[7,8]},{invoiceMinor:39999},{tenantId:'other'}]){
      expect(selectReferralProgram([targeted],{...facts,...override})).toBeNull();
    }
  });
  it('supports inactivity with an exact threshold and no missing date assumption', () => {
    const reactivation={...base,inviteeAudience:'INACTIVE' as const};
    const visited={...facts,inviteeHasPaidVisit:true};
    expect(selectReferralProgram([reactivation],{...visited,inviteeDaysSinceLastPaidVisit:90})).toEqual(reactivation);
    expect(selectReferralProgram([reactivation],{...visited,inviteeDaysSinceLastPaidVisit:89})).toBeNull();
    expect(selectReferralProgram([reactivation],visited)).toBeNull();
  });
  it.each([{codeActive:false},{alreadyClaimed:true},{referrerHasPaidVisit:false},{inviteeId:1}])(
    'fails closed on protected eligibility %o', override => {
      expect(selectReferralProgram([challenge],{...facts,...override})).toBeNull();
    },
  );
  it('rejects mismatched progress scope and stale or inconsistent awards', () => {
    for(const override of [{tenantId:'other'},{referrerId:5},{version:2},{programId:'other'},{alreadyAwarded:1}]){
      expect(()=>simulateReferralReward(challenge,facts,{...progress,...override})).toThrow('INVALID_REFERRAL_PROGRESS');
    }
  });
  it('rejects invalid rates, dates, tiers and timezone', () => {
    expect(()=>assertReferralProgram({...base,friendDiscountBps:10000})).toThrow();
    expect(()=>assertReferralProgram({...base,startsAtUtc:'2026-02-31T00:00:00Z'})).toThrow();
    expect(()=>assertReferralProgram({...base,timeZone:'invalid-zone'})).toThrow();
    expect(()=>assertReferralProgram({...challenge,reward:{kind:'MONTHLY_TIERS',unit:'COINS',tiers:[{count:1,total:20},{count:2,total:19}]}})).toThrow();
  });
});
