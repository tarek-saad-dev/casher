import 'server-only';
/** Fixed CUT activation scope, not a generic SaaS branch policy.
 * All consumers join dbo.TblBranch as br using the claimed legacy branch.
 */
export const CUT_GLEEM_BRANCH_SQL="(br.BranchID=1 AND UPPER(br.BranchCode)=N'GLEEM' AND br.IsActive=1)";
export const CUT_CAMP_BRANCH_SQL="(br.BranchID=3 AND UPPER(br.BranchCode)=N'CAMP_CAESAR' AND br.IsActive=1)";
export const CUT_CANONICAL_BRANCH_IDENTITY_SQL=`(${CUT_GLEEM_BRANCH_SQL} OR ${CUT_CAMP_BRANCH_SQL})`;
export const CUT_CANONICAL_BRANCH_SCOPE_SQL=`(${CUT_CANONICAL_BRANCH_IDENTITY_SQL} AND (SELECT COUNT(*) FROM dbo.Location canon WHERE canon.LegacyBranchId=br.BranchID AND canon.Status=N'active')=1)`;
