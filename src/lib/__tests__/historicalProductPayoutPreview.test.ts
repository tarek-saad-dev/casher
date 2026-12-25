import {describe,it,expect} from 'vitest';
import {projectHistoricalProductPayoutPreview} from '@/lib/services/historicalProductPayoutPreview';
const scope={tenantId:'da1bbe10-94ab-42b3-88bf-76dd0905b201',branchId:7};
describe('historical product payout preview only',()=>{
 it('keeps owner-confirmed 100/150 product amounts separate from unknown beneficiary and candidate sale',()=>{
  const preview=projectHistoricalProductPayoutPreview(scope,[{documentId:511550,cashMoveId:21,amountMinor:10000,PaymentMethodID:1,movementDate:'2026-12-20',noteCandidate:1,linkCount:0}],
    [{invoiceId:70,invoiceType:'مبيعات',invoiceDate:'2026-12-12',netMinor:50000}]);
  expect(preview.movements[0]).toMatchObject({sourceStatus:'verified',recipientEmployeeId:null,noteCandidateOnly:true,linkedDebitMinor:null,
    candidates:[{invoiceId:70,linkStatus:'candidate_only'}],correctionStatus:'review_only'});
  expect(preview.movements[1]).toMatchObject({sourceStatus:'review',cashMoveId:null,linkedDebitMinor:null});
  expect(preview.applyEnabled).toBe(false);
  expect(preview.fingerprint).toHaveLength(64);
 });
 it('does not accept conflicting direct and mapped identity or duplicate cash proof',()=>{
  const row={documentId:511550,cashMoveId:21,amountMinor:10000,PaymentMethodID:1,movementDate:'2026-12-20',directEmployeeId:2,mappedEmployeeId:3,linkCount:1,debitMinor:10000,linkEmployeeId:2};
  expect(projectHistoricalProductPayoutPreview(scope,[row],[]).movements[0]).toMatchObject({recipientConflict:true,recipientEmployeeId:null,linkedDebitMinor:null});
  expect(projectHistoricalProductPayoutPreview(scope,[row,row],[]).movements[0].sourceStatus).toBe('review');
 });
});
