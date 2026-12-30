import {describe,it,expect} from 'vitest';
import {projectUnifiedPartnerBucketsDraft} from '../unifiedPartnerProjectionMapperDraft';
const raw={month:'2026-12',salaryMinor:10000,combinedTargetMinor:2000,advanceMinor:12000,payoutMinor:0,
 allocatedRetailAdvanceMinor:2000,allocatedRetailPayoutMinor:0,settlementCreditsMinor:700,settlementDebitsMinor:200,
 legacyRetailSettlementCreditsMinor:0,legacyRetailSettlementDebitsMinor:0};
const proof={month:'2026-12',ordinaryAccruedMinor:10000,productNetMinor:2000,cashMinor:12000,retailCashPaidMinor:2000,
 retailSettlementCreditsMinor:400,retailSettlementDebitsMinor:200,attributionReview:false};
describe('current exact unified partner bucket projection',()=>{
 it('removes retail earned, existing paid cash once, and proved retail settlement only',()=>{
  expect(projectUnifiedPartnerBucketsDraft(raw,proof)).toEqual({ordinaryAccruedMinor:10000,ordinaryTargetMinor:0,advanceMinor:10000,payoutMinor:0,settlementCreditsMinor:300,settlementDebitsMinor:0});
 });
 it('retains historical report and refuses unproved/overlapping evidence',()=>{
  expect(projectUnifiedPartnerBucketsDraft({...raw,month:'2026-11'},proof)).toBeNull();
  expect(()=>projectUnifiedPartnerBucketsDraft(raw,{...proof,attributionReview:true})).toThrow('يحتاج مراجعة');
  expect(()=>projectUnifiedPartnerBucketsDraft(raw,{...proof,retailCashPaidMinor:4000})).toThrow();
  expect(()=>projectUnifiedPartnerBucketsDraft(raw,{...proof,productNetMinor:1000})).toThrow();
  expect(()=>projectUnifiedPartnerBucketsDraft(raw,{...proof,retailSettlementCreditsMinor:800})).toThrow();
 });
 it('retail reversal keeps actual prior paid history excluded and ordinary costs unchanged',()=>{
  expect(projectUnifiedPartnerBucketsDraft({...raw,combinedTargetMinor:0,advanceMinor:300,allocatedRetailAdvanceMinor:300,
   settlementCreditsMinor:0,settlementDebitsMinor:0},{...proof,ordinaryAccruedMinor:10000,productNetMinor:0,cashMinor:300,retailCashPaidMinor:300,
    retailSettlementCreditsMinor:0,retailSettlementDebitsMinor:0})).toMatchObject({ordinaryAccruedMinor:10000,ordinaryTargetMinor:0,advanceMinor:0});
 });
});
