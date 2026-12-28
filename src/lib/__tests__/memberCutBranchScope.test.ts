import {describe,it,expect} from 'vitest';
import {CUT_GLEEM_BRANCH_SQL,CUT_CAMP_BRANCH_SQL,CUT_CANONICAL_BRANCH_IDENTITY_SQL,CUT_CANONICAL_BRANCH_SCOPE_SQL} from '@/lib/booking/memberCutBranchScope';
describe('fixed CUT member cancellation scope',()=>{
 it('binds only branch 1/GLEEM or branch 3/CAMP_CAESAR and active branch',()=>{
   expect(CUT_GLEEM_BRANCH_SQL).toContain("br.BranchID=1 AND UPPER(br.BranchCode)=N'GLEEM' AND br.IsActive=1");
   expect(CUT_CAMP_BRANCH_SQL).toContain("br.BranchID=3 AND UPPER(br.BranchCode)=N'CAMP_CAESAR' AND br.IsActive=1");
   expect(CUT_CANONICAL_BRANCH_IDENTITY_SQL).toContain(CUT_GLEEM_BRANCH_SQL);
   expect(CUT_CANONICAL_BRANCH_IDENTITY_SQL).toContain(CUT_CAMP_BRANCH_SQL);
 });
 it('requires global unique active location for the exact branch',()=>{
   expect(CUT_CANONICAL_BRANCH_SCOPE_SQL).toContain(CUT_CANONICAL_BRANCH_IDENTITY_SQL);
   expect(CUT_CANONICAL_BRANCH_SCOPE_SQL).toContain("canon.LegacyBranchId=br.BranchID AND canon.Status=N'active'");
   expect(CUT_CANONICAL_BRANCH_SCOPE_SQL).toContain(')=1');
 });
});