import {describe,it,expect} from 'vitest';
import {parseProgramAnalyticsResponse} from '@/lib/referrals/programAnalyticsContract';
const id='program',month='2026-12';
const group={version:1,unit:'CREDIT_MINOR',grossClaims:3,distinctReferrers:1,appliedClaims:2,reversedClaims:1,positiveAwards:3,grossRewardMinor:7500,grossCoins:null,voucherAllocations:null};
const report={programId:id,monthKey:month,grossClaims:3,appliedClaims:2,reversedClaims:1,reversalRateBps:3333,financiallyEnabled:false,groups:[group]};
const parse=(r:unknown)=>parseProgramAnalyticsResponse({ok:true,report:r},id,month);
describe('program analytics response boundary',()=>{
 it('accepts the exact cohort and separate reward units',()=>expect(parse(report)).toEqual(report));
 it('accepts an authoritative empty month',()=>expect(parse({...report,grossClaims:0,appliedClaims:0,reversedClaims:0,reversalRateBps:null,groups:[]})).toMatchObject({grossClaims:0}));
 it.each([{...report,programId:'foreign'},{...report,monthKey:'2026-11'},{...report,financiallyEnabled:true},{...report,grossClaims:5},{...report,reversalRateBps:0},{...report,groups:[{...group,grossCoins:75}]},{...report,groups:[group,group]}])('rejects inconsistent or mixed-unit data',bad=>expect(()=>parse(bad)).toThrow('INVALID_ANALYTICS_RESPONSE'));
});
