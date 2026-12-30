import { describe,it,expect,vi } from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({sql:{}}));
vi.mock('@/lib/services/productTargetLedgerService',()=>({readProductPostingById:vi.fn()}));
vi.mock('@/lib/services/productTargetClaimRolloverService',()=>({readProductClaimBalances:vi.fn()}));
vi.mock('@/lib/services/productTargetPayoutAllocationService',()=>({allocateProductTargetPayout:vi.fn()}));
import { assertDirectProductClaimAgreement,unifiedProductAllocationRequestId } from '../unifiedEmployeeProductBridgeDraft';
import type { ProductPosting } from '@/lib/services/productTargetLedgerService';
const tenant='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const scope={tenantId:tenant,branchId:3,employeeId:21,payrollMonth:'2026-12'};
const posting:ProductPosting={PostingID:90,TenantID:tenant,BranchID:3,InvType:'مبيعات',InvID:5,SourceRequestID:'11111111-1111-4111-8111-111111111111',SourceVersion:1,
 SellerEmpID:21,OperatorUserID:7,BusinessDate:'2026-12-02',PostingDate:'2026-12-02',PayrollMonth:'2026-12',NetMinor:5000,EarnedMinor:1000,Kind:'credit',OriginalPostingID:null,
 ReversalProofID:null,LedgerEntryID:19,OperationRequestID:'11111111-1111-4111-8111-111111111111',ActorUserID:7,LedgerMatches:1};
const input={scope,posting,originalMinor:1000,reducedMinor:0,consumedMinor:300,activeMoves:0,remainingMinor:700};
describe('direct product claim bridge readiness',()=>{
 it('has stable distinct product-allocation key per expense and posting',()=>{
  const id=unifiedProductAllocationRequestId(posting.SourceRequestID,90);
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(unifiedProductAllocationRequestId(posting.SourceRequestID.toUpperCase(),90)).toBe(id);
  expect(unifiedProductAllocationRequestId(posting.SourceRequestID,91)).not.toBe(id);
  expect(()=>unifiedProductAllocationRequestId('invalid',90)).toThrow();
 });
 it('requires independent original/current claim capacity to agree exactly',()=>{
  expect(()=>assertDirectProductClaimAgreement(input)).not.toThrow();
  for(const v of [{remainingMinor:699},{remainingMinor:1000},{reducedMinor:1},{activeMoves:1},{consumedMinor:1001}])
   expect(()=>assertDirectProductClaimAgreement({...input,...v})).toThrow();
 });
 it('rejects stale/foreign/ambiguous/reversed posting, including cross-period claims',()=>{
  for(const p of [{BranchID:1},{SellerEmpID:22},{TenantID:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'},{PayrollMonth:'2027-01'},{LedgerMatches:0},{Kind:'reversal' as const}])
   expect(()=>assertDirectProductClaimAgreement({...input,posting:{...posting,...p}})).toThrow();
 });
});