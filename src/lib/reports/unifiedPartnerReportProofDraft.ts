import 'server-only';
import {getPool,sql} from '@/lib/db';
import {getSession} from '@/lib/session';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from './unifiedEmployeeExpenseDraftPolicy';
import {readUnifiedEmployeePartnerCostCenterDraft} from './unifiedEmployeePartnerCostCenterSqlDraft';
import type {UnifiedPartnerProjectionProof} from './unifiedPartnerProjectionMapperDraft';
/** Internal to the existing authorized partner report. Same signed caller and
 * branch; does not grant access or widen report request scope. */
export async function getUnifiedPartnerProjectionProofDraft(tenantId:string,branchId:number,month:string,employeeIds:readonly number[]){
 if(!UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE||month<'2026-12')return undefined;
 const session=await getSession();
 if(!session||String(session.TenantId).toLowerCase()!==tenantId.toLowerCase()||!Number.isSafeInteger(session.UserID)||session.UserID<=0)throw Error('جلسة تقرير الشركة غير مطابقة للمنشأة');
 const ids=[...new Set(employeeIds)].sort((a,b)=>a-b);
 if(ids.length>1000||ids.some(n=>!Number.isSafeInteger(n)||n<=0))throw Error('Invalid bounded partner employee scope');
 const tx=new sql.Transaction(await getPool());
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const result=new Map<number,UnifiedPartnerProjectionProof>();
  for(const employeeId of ids){
   const scopeProof=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('branch',sql.Int,branchId).input('emp',sql.Int,employeeId).input('month',sql.Char(7),month).query(`
    SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting WITH(HOLDLOCK) WHERE TenantID=@tenant AND BranchID=@branch AND SellerEmpID=@emp AND PayrollMonth<=@month)
     OR EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationSource WITH(HOLDLOCK) WHERE TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND CostCenter=N'retail-product') THEN 1 ELSE 0 END ProductExposure,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.TblEmpLedgerEntry l WITH(HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
       WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month AND l.IsVoided=0 AND l.EntryReason=N'settlement'
        AND (ISNULL(l.RefType,N'') LIKE N'ProductTargetClaimRollover:%' OR NOT EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent a WITH(HOLDLOCK) WHERE a.TenantID=@tenant AND a.BranchID=@branch AND a.EmpID=@emp AND a.PayrollMonth=@month AND a.LedgerEntryID=l.ID)
          OR EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent a WITH(HOLDLOCK) JOIN dbo.EmployeeExpenseAllocationLine x WITH(HOLDLOCK) ON x.EventID=a.EventID
             LEFT JOIN dbo.EmployeeExpenseAllocationSource src WITH(HOLDLOCK) ON src.SourceSliceID=x.SourceSliceID
             WHERE a.TenantID=@tenant AND a.BranchID=@branch AND a.EmpID=@emp AND a.PayrollMonth=@month AND a.LedgerEntryID=l.ID AND(x.SourceSliceID IS NULL OR src.CostCenter IS NULL OR src.CostCenter=N'unknown')))) THEN 1 ELSE 0 END ReviewSettlement;`);
   const evidence=scopeProof.recordset[0];
   if(!evidence?.ProductExposure&&!evidence?.ReviewSettlement)continue;
   const p=await readUnifiedEmployeePartnerCostCenterDraft(tx,{tenantId,branchId,actorUserId:session.UserID},month,employeeId);
   if(p.state!=='proof-only'||p.accrual.state!=='proved')throw Error('يحتاج مراجعة: دليل تكلفة الموظف غير متاح');
   result.set(employeeId,{month,ordinaryAccruedMinor:p.accrual.ordinaryAccruedMinor,productNetMinor:p.accrual.productNetMinor,
    cashMinor:p.cashMinor,retailCashPaidMinor:p.retailCashPaidMinor,retailSettlementCreditsMinor:p.retailSettlementCreditsMinor,
    retailSettlementDebitsMinor:p.retailSettlementDebitsMinor,attributionReview:p.attributionReview||Boolean(evidence.ReviewSettlement&&p.unprovedSettlementMinor>0)});
  }
  await tx.commit();return result;
 }catch(e){try{await tx.rollback()}catch{}throw e;}
}
