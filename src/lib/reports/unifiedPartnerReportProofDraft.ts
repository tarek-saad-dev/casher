import 'server-only';
import type {Transaction} from 'mssql';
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
 const tx=new sql.Transaction(await getPool());
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  const result=await readUnifiedPartnerProjectionProofDraft(tx,{tenantId,branchId,actorUserId:session.UserID},month,employeeIds);
  await tx.commit();return result;
 }catch(e){try{await tx.rollback()}catch{}throw e;}
}
/** Fixture-verifiable exact scoped read, only inside signed caller transaction. */
export async function readUnifiedPartnerProjectionProofDraft(tx:Transaction,scope:{tenantId:string;branchId:number;actorUserId:number},month:string,employeeIds:readonly number[]){
 const {tenantId,branchId,actorUserId}=scope;
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||!Number.isSafeInteger(actorUserId)||actorUserId<=0)throw Error('Invalid partner proof scope');
 if(month<'2026-12')return new Map<number,UnifiedPartnerProjectionProof>();
 const ids=[...new Set(employeeIds)].sort((a,b)=>a-b);
 if(ids.length>1000||ids.some(n=>!Number.isSafeInteger(n)||n<=0))throw Error('Invalid bounded partner employee scope');

 await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('branch',sql.Int,branchId).query(`
 IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51671,'Partner proof needs caller transaction',1;
 DECLARE @lock int,@key nvarchar(255);
 SET @key=N'ProductTargetLedger:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+CONVERT(nvarchar(20),@branch);
 EXEC @lock=sys.sp_getapplock @Resource=@key,@LockMode='Shared',@LockOwner='Transaction',@LockTimeout=10000;
 IF @lock<0 THROW 51672,'Partner proof scope lock unavailable',1;
 IF (SELECT COUNT_BIG(*) FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch)<>1
   OR NOT EXISTS(SELECT 1 FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch AND TenantId=@tenant)
   OR NOT EXISTS(SELECT 1 FROM dbo.TblBranch WITH(HOLDLOCK) WHERE BranchID=@branch AND IsActive=1)
  THROW 51673,'Invalid partner proof branch',1;`);
  const result=new Map<number,UnifiedPartnerProjectionProof>();
  for(const employeeId of ids){
   const scopeProof=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('branch',sql.Int,branchId).input('emp',sql.Int,employeeId).input('month',sql.Char(7),month).query(`
    IF NOT EXISTS(SELECT 1 FROM dbo.TblEmp WITH(HOLDLOCK) WHERE EmpID=@emp AND TenantId=@tenant) THROW 51674,'Employee outside partner proof tenant',1;
    SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting WITH(HOLDLOCK) WHERE TenantID=@tenant AND BranchID=@branch AND SellerEmpID=@emp AND PayrollMonth<=@month)
     OR EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationSource WITH(HOLDLOCK) WHERE TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND CostCenter=N'retail-product') THEN 1 ELSE 0 END ProductExposure,
     CASE WHEN EXISTS(SELECT 1 FROM dbo.TblEmpLedgerEntry l WITH(HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
       WHERE l.BranchID=@branch AND l.EmpID=@emp AND (l.PayrollMonth=@month OR(l.PayrollMonth IS NULL AND l.EntryDate>=CONVERT(date,@month+N'-01') AND l.EntryDate<DATEADD(month,1,CONVERT(date,@month+N'-01')))) AND l.IsVoided=0 AND l.EntryReason=N'settlement'
        AND (ISNULL(l.RefType,N'') LIKE N'ProductTargetClaimRollover:%' OR NOT EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent a WITH(HOLDLOCK) WHERE a.TenantID=@tenant AND a.BranchID=@branch AND a.EmpID=@emp AND a.PayrollMonth=@month AND a.LedgerEntryID=l.ID)
          OR EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent a WITH(HOLDLOCK) JOIN dbo.EmployeeExpenseAllocationLine x WITH(HOLDLOCK) ON x.EventID=a.EventID
             LEFT JOIN dbo.EmployeeExpenseAllocationSource src WITH(HOLDLOCK) ON src.SourceSliceID=x.SourceSliceID
             WHERE a.TenantID=@tenant AND a.BranchID=@branch AND a.EmpID=@emp AND a.PayrollMonth=@month AND a.LedgerEntryID=l.ID AND(x.SourceSliceID IS NULL OR src.CostCenter IS NULL OR src.CostCenter=N'unknown')))) THEN 1 ELSE 0 END ReviewSettlement;`);
   const evidence=scopeProof.recordset[0];
   if(!evidence?.ProductExposure&&!evidence?.ReviewSettlement)continue;
   const p=await readUnifiedEmployeePartnerCostCenterDraft(tx,{tenantId,branchId,actorUserId},month,employeeId);
   if(p.state!=='proof-only'||p.accrual.state!=='proved')throw Error('يحتاج مراجعة: دليل تكلفة الموظف غير متاح');
   result.set(employeeId,{month,ordinaryAccruedMinor:p.accrual.ordinaryAccruedMinor,productNetMinor:p.accrual.productNetMinor,
    cashMinor:p.cashMinor,retailCashPaidMinor:p.retailCashPaidMinor,retailSettlementCreditsMinor:p.retailSettlementCreditsMinor,
    retailSettlementDebitsMinor:p.retailSettlementDebitsMinor,attributionReview:p.attributionReview||Boolean(evidence.ReviewSettlement&&p.unprovedSettlementMinor>0)});
  }

 return result;
}
