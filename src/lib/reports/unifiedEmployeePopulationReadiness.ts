import 'server-only';
import {getPool,sql} from '@/lib/db';
import type {Transaction} from 'mssql';
import {readUnifiedEmployeeExpenseDraftBalance,readUnifiedEmployeeExpenseDraftSources} from '@/lib/reports/unifiedEmployeeExpenseSqlDraft';
import {planUnifiedEmployeeExpense,type EmployeeExpenseScope} from '@/lib/reports/unifiedEmployeeExpenseAllocation';

export type ReadinessScope={tenantId:string;branchId:number;actorUserId:number;payrollMonth:string};
const MAX_ACCOUNTS=32, MAX_MS=5000;
const EVIDENCE_TABLES=['EmployeeExpenseAllocationEvent','EmployeeExpenseAllocationSource','EmployeeExpenseAllocationLine','EmployeeExpensePayrollDeductionRevision','EmployeeExpensePayrollDeductionLine','EmployeeExpenseOrdinaryCreditRevision','EmployeeExpenseOrdinaryCreditRevisionLine','EmployeeExpenseAttendanceNotice','EmployeeExpenseManualTargetRequest'] as const;
export class UnifiedPopulationReadinessError extends Error{constructor(message:string,readonly statusCode:403|409|503=503){super(message);}}
const unavailable=()=>new UnifiedPopulationReadinessError('تعذر إثبات جاهزية الأرصدة للفرع؛ لم يتم تغيير أي حساب',503);
const exact=(value:unknown)=>{if(value===null||value===undefined||!Number.isSafeInteger(Number(value)))throw unavailable();return Number(value);};
function bind(tx:Transaction,s:ReadinessScope){return new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('actor',sql.Int,s.actorUserId).input('month',sql.Char(7),s.payrollMonth);}
/** Bounded diagnostic only; never an activation decision and never a source write.
 * Caller is an authenticated manager with active branch report permission.
 * A coherent serializable read uses short lock timeout and small account/time
 * bounds; unavailable/timeout is never treated as zero or an eligible account. */
export async function readUnifiedEmployeePopulationReadiness(scope:ReadinessScope){
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(scope.tenantId)||!Number.isSafeInteger(scope.branchId)||scope.branchId<=0||!Number.isSafeInteger(scope.actorUserId)||scope.actorUserId<=0||!/^\d{4}-(0[1-9]|1[0-2])$/.test(scope.payrollMonth)||scope.payrollMonth<'2026-12')throw new UnifiedPopulationReadinessError('بيانات الجاهزية غير صالحة',409);
 const pool=await getPool(),tx=new sql.Transaction(pool);
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);let previousTimeout:number|undefined;
 const started=Date.now();
 const budget=()=>{if(Date.now()-started>MAX_MS)throw unavailable();};
 async function restoreTimeout(){if(previousTimeout!==undefined){await new sql.Request(tx).query('SET LOCK_TIMEOUT '+previousTimeout);previousTimeout=undefined;}}
 try{
  const timeout=await new sql.Request(tx).query('SELECT @@LOCK_TIMEOUT AS PreviousTimeout;SET LOCK_TIMEOUT 750;');
  previousTimeout=exact(timeout.recordset[0]?.PreviousTimeout);
  const owned=await bind(tx,scope).query(`
    SELECT (SELECT COUNT_BIG(*) FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch) LocationCount,
      (SELECT COUNT_BIG(*) FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch AND TenantId=@tenant AND Status=N'active') OwnedCount,
      (SELECT COUNT_BIG(*) FROM dbo.TenantMembership m WITH(HOLDLOCK) JOIN dbo.Tenant t WITH(HOLDLOCK) ON t.TenantId=m.TenantId AND t.Status=N'active' WHERE m.TenantId=@tenant AND m.LegacyUserId=@actor) MemberCount,
      (SELECT COUNT_BIG(*) FROM dbo.TblUserBranchAccess a WITH(HOLDLOCK) JOIN dbo.TblBranch b WITH(HOLDLOCK) ON b.BranchID=a.BranchID
        WHERE a.UserID=@actor AND a.BranchID=@branch AND a.IsActive=1 AND a.CanViewReports=1 AND b.IsActive=1
          AND a.ValidFrom<=SYSUTCDATETIME() AND (a.ValidTo IS NULL OR a.ValidTo>SYSUTCDATETIME())) ReportCount;`);
  if(!owned.recordset[0]||['LocationCount','OwnedCount','MemberCount','ReportCount'].some(k=>exact(owned.recordset[0][k])!==1))throw new UnifiedPopulationReadinessError('الفرع غير متاح لهذه المراجعة',403);
  const screen=await bind(tx,scope).query(`
    WITH scoped AS(
     SELECT l.EmpID,l.EntryDirection,l.EntryReason,
       CASE WHEN l.Amount IS NULL OR l.Amount<0 OR TRY_CONVERT(decimal(38,0),l.Amount*100) IS NULL OR l.Amount*100<>TRY_CONVERT(decimal(38,0),l.Amount*100) OR l.EntryDirection IS NULL OR l.EntryDirection NOT IN(N'credit',N'debit') THEN 1 ELSE 0 END Invalid,
       TRY_CONVERT(decimal(38,0),l.Amount*100) Minor
     FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
     WHERE l.BranchID=@branch AND l.IsVoided=0 AND (l.PayrollMonth=@month OR(l.PayrollMonth IS NULL AND l.EntryDate>=CONVERT(date,@month+'-01') AND l.EntryDate<DATEADD(month,1,CONVERT(date,@month+'-01'))))
    ), accounts AS(
     SELECT EmpID,SUM(CASE WHEN Invalid=0 AND EntryDirection=N'credit' THEN Minor WHEN Invalid=0 AND EntryDirection=N'debit' THEN -Minor ELSE CONVERT(decimal(38,0),0) END) BalanceMinor,SUM(CONVERT(bigint,Invalid)) InvalidRows FROM scoped GROUP BY EmpID
    )
    SELECT (SELECT COUNT_BIG(*) FROM accounts) AccountCount,(SELECT COUNT_BIG(*) FROM accounts WHERE InvalidRows=0 AND BalanceMinor>0) PositiveAccounts,
     (SELECT COUNT_BIG(*) FROM accounts WHERE InvalidRows=0 AND BalanceMinor=0) ZeroAccounts,(SELECT COUNT_BIG(*) FROM accounts WHERE InvalidRows=0 AND BalanceMinor<0) NegativeAccounts,
     (SELECT COUNT_BIG(*) FROM accounts WHERE InvalidRows>0) InvalidAccounts,
     COUNT_BIG(*) ActiveRows,COALESCE(SUM(CONVERT(bigint,Invalid)),0) InvalidRows,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason=N'settlement' THEN 1 ELSE 0 END)),0) SettlementCredits,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason=N'employee_funding' THEN 1 ELSE 0 END)),0) FundingCredits,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason=N'tip' THEN 1 ELSE 0 END)),0) TipCredits,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason=N'product_target' THEN 1 ELSE 0 END)),0) ProductCredits,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND EntryReason IN(N'monthly_salary',N'hourly_wage',N'target',N'commission',N'bonus') THEN 1 ELSE 0 END)),0) OrdinaryCredits,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'credit' AND (EntryReason IS NULL OR EntryReason NOT IN(N'settlement',N'employee_funding',N'tip',N'product_target',N'monthly_salary',N'hourly_wage',N'target',N'commission',N'bonus')) THEN 1 ELSE 0 END)),0) OtherCredits,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'debit' AND EntryReason IN(N'deduction',N'adjustment') THEN 1 ELSE 0 END)),0) DeductionAdjustmentRows,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'debit' AND EntryReason IN(N'advance',N'payout') THEN 1 ELSE 0 END)),0) ExpenseRows,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'debit' AND EntryReason=N'product_target_reversal' THEN 1 ELSE 0 END)),0) ProductReversalRows,
     COALESCE(SUM(CONVERT(bigint,CASE WHEN Invalid=0 AND EntryDirection=N'debit' AND (EntryReason IS NULL OR EntryReason NOT IN(N'deduction',N'adjustment',N'advance',N'payout',N'settlement',N'product_target_reversal')) THEN 1 ELSE 0 END)),0) OtherDebitRows
    FROM scoped;`);
  budget();if(screen.recordset.length!==1)throw unavailable();
  const screening=Object.fromEntries(Object.entries(screen.recordset[0] as Record<string,unknown>).map(([k,v])=>[k,exact(v)]));
  const names=EVIDENCE_TABLES.map(n=>"N'"+n+"'").join(',');
  const metadata=await bind(tx,scope).query(`SELECT COUNT_BIG(*) AS TableCount,CASE WHEN USER_NAME()=N'dbo' OR IS_SRVROLEMEMBER(N'sysadmin')=1 THEN 1 ELSE 0 END AS MetadataVisible FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id WHERE s.name=N'dbo' AND t.name IN(${names});`);
  const tableCount=exact(metadata.recordset[0]?.TableCount);
  // DATABASE VIEW DEFINITION can coexist with object/schema DENY. Only
  // trusted dbo/sysadmin context warrants claiming absence from metadata.
  const metadataVisible=exact(metadata.recordset[0]?.MetadataVisible)===1;
  let schemaState:'unknown'|'absent'|'partial'|'present-unregistered'|'registered' = tableCount===9?'present-unregistered':!metadataVisible?'unknown':tableCount===0?'absent':'partial';
  let exactEvidence:null|{accounts:number;reconciledPositive:number;reconciledZeroOrDebt:number;unknownCostCenter:number;balanceReview:number;evidenceUnavailable:number}=null;
  if(tableCount===9){
   const registry=await bind(tx,scope).query(`IF OBJECT_ID(N'dbo.DrvoSchemaMigration',N'U') IS NOT NULL
       SELECT TOP(2) MigrationId,MigrationKey,Checksum FROM dbo.DrvoSchemaMigration WHERE MigrationId=70 OR MigrationKey=N'unified-employee-expense-evidence';
     ELSE SELECT CAST(NULL AS int) MigrationId,CAST(NULL AS nvarchar(64)) MigrationKey,CAST(NULL AS nvarchar(64)) Checksum WHERE 1=0;`);
   const row=registry.recordset[0];
   if(registry.recordset.length===1&&Number(row.MigrationId)===70&&row.MigrationKey==='unified-employee-expense-evidence'&&row.Checksum==='875ba25942c5f954566db3dd0146205a2502f1297a2706bd2b53356173c8ef64')schemaState='registered';
  }
  if(schemaState==='registered'){
   // Account union is internal only; no employee identifiers in the response.
   // Include retained evidence even if the current active ledger has zero rows.
   const people=await bind(tx,scope).query(`WITH IDs AS(
      SELECT l.EmpID FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant WHERE l.BranchID=@branch AND l.IsVoided=0 AND (l.PayrollMonth=@month OR(l.PayrollMonth IS NULL AND l.EntryDate>=CONVERT(date,@month+'-01') AND l.EntryDate<DATEADD(month,1,CONVERT(date,@month+'-01'))))
      UNION SELECT EmpID FROM dbo.EmployeeExpenseAllocationSource WHERE TenantID=@tenant AND BranchID=@branch AND PayrollMonth=@month
      UNION SELECT EmpID FROM dbo.EmployeeExpenseAllocationEvent WHERE TenantID=@tenant AND BranchID=@branch AND PayrollMonth=@month
      UNION SELECT EmpID FROM dbo.EmployeeExpensePayrollDeductionRevision WHERE TenantID=@tenant AND BranchID=@branch AND PayrollMonth=@month
      UNION SELECT EmpID FROM dbo.EmployeeExpenseOrdinaryCreditRevision WHERE TenantID=@tenant AND BranchID=@branch AND PayrollMonth=@month
     ) SELECT TOP(${MAX_ACCOUNTS+1}) EmpID FROM IDs ORDER BY EmpID;`);
   if(people.recordset.length>MAX_ACCOUNTS)throw unavailable();
   exactEvidence={accounts:people.recordset.length,reconciledPositive:0,reconciledZeroOrDebt:0,unknownCostCenter:0,balanceReview:0,evidenceUnavailable:0};
   for(const person of people.recordset){
    budget();
    const employeeId=exact(person.EmpID);if(employeeId<=0)throw unavailable();
    const scoped:EmployeeExpenseScope={tenantId:scope.tenantId,branchId:scope.branchId,payrollMonth:scope.payrollMonth,employeeId};
    try{
     const balance=await readUnifiedEmployeeExpenseDraftBalance(tx,scoped);
     const sources=await readUnifiedEmployeeExpenseDraftSources(tx,scoped,scope.actorUserId,new Map());
     const plan=planUnifiedEmployeeExpense({scope:scoped,amountMinor:1,balanceBeforeMinor:balance,sources});
     // Equal residual net at any balance is not proof of a fully attributed account.
     // An unlinked legacy row can cancel another unlinked row. Do not call it reconciled.
     const coverage=await bind(tx,scope).input('emp',sql.Int,employeeId).query(`
       SELECT COUNT_BIG(*) AS Unlinked FROM dbo.TblEmpLedgerEntry l
       WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.IsVoided=0
        AND (l.PayrollMonth=@month OR(l.PayrollMonth IS NULL AND l.EntryDate>=CONVERT(date,@month+'-01') AND l.EntryDate<DATEADD(month,1,CONVERT(date,@month+'-01'))))
        AND NOT EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationSource x WHERE x.TenantID=@tenant AND x.BranchID=@branch AND x.EmpID=@emp AND x.PayrollMonth=@month AND x.CreditLedgerEntryID=l.ID)
        AND NOT EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent x WHERE x.TenantID=@tenant AND x.BranchID=@branch AND x.EmpID=@emp AND x.PayrollMonth=@month AND x.LedgerEntryID=l.ID)
        AND NOT EXISTS(SELECT 1 FROM dbo.EmployeeExpensePayrollDeductionRevision x WHERE x.TenantID=@tenant AND x.BranchID=@branch AND x.EmpID=@emp AND x.PayrollMonth=@month AND x.LedgerEntryID=l.ID);`);
     if(plan.status==='balance-reconciliation-required'||exact(coverage.recordset[0]?.Unlinked)>0)exactEvidence.balanceReview++;
     else if(sources.some(x=>x.costCenter==='unknown'&&(balance<=0||x.netCapacityMinor>x.consumedMinor))||plan.status==='cost-center-review')exactEvidence.unknownCostCenter++;
     else if(balance>0)exactEvidence.reconciledPositive++;
     else exactEvidence.reconciledZeroOrDebt++;
    }catch(error){
     if((error as {statusCode?:number})?.statusCode===409)exactEvidence.evidenceUnavailable++;
     else throw error;
    }
   }
  }
  budget();await restoreTimeout();budget();await tx.commit();
  return {branchId:scope.branchId,payrollMonth:scope.payrollMonth,schemaState,screening,exactEvidence,automaticAttributionReady:false,requiresIndependentReleaseReview:true};
 }catch(error){
  try{await restoreTimeout();}catch{/* original failure */}
  try{await tx.rollback();}catch{/* original failure */}
  if(error instanceof UnifiedPopulationReadinessError)throw error;
  throw unavailable();
 }
}
