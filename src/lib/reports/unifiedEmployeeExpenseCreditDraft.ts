import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import {readFreshCreditInitialDebt} from './unifiedEmployeeInitialCreditDebtDraft';
import type { EmployeeExpenseScope } from './unifiedEmployeeExpenseAllocation';
const reject=(message:string):never=>{throw new Error(message);};
/** New credits must take the same product/employee locks in the same order
 * before cash/ledger writes. No request lock because credit writer owns its
 * existing request identity. */
export async function lockUnifiedExpenseCreditScope(tx:Transaction,s:EmployeeExpenseScope){
  await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId)
    .input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth).query(`
    IF @@TRANCOUNT=0 OR XACT_STATE()<>1 OR @month<N'2026-12' OR TRY_CONVERT(date,@month+N'-01') IS NULL
      THROW 51487,'Invalid new employee source scope',1;
    DECLARE @result int,@resource nvarchar(255);
    SET @resource=N'ProductTargetLedger:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+CONVERT(nvarchar(20),@branch);
    EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
    IF @result<0 THROW 51488,'New employee source product lock unavailable',1;
    SET @resource=N'EmployeeExpenseAllocation:'+LOWER(CONVERT(nvarchar(36),@tenant))+N':'+CONVERT(nvarchar(20),@branch)+N':'+CONVERT(nvarchar(20),@emp)+N':'+@month;
    EXEC @result=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
    IF @result<0 THROW 51489,'New employee source lock unavailable',1;
    IF (SELECT COUNT_BIG(*) FROM dbo.Location WITH(UPDLOCK,HOLDLOCK) WHERE LegacyBranchId=@branch)<>1
      OR NOT EXISTS(SELECT 1 FROM dbo.Location WITH(UPDLOCK,HOLDLOCK) WHERE LegacyBranchId=@branch AND TenantId=@tenant)
      OR NOT EXISTS(SELECT 1 FROM dbo.TblBranch WITH(UPDLOCK,HOLDLOCK) WHERE BranchID=@branch AND IsActive=1)
      OR NOT EXISTS(SELECT 1 FROM dbo.TblEmp WITH(UPDLOCK,HOLDLOCK) WHERE EmpID=@emp AND TenantId=@tenant)
      THROW 51490,'New employee source tenant mismatch',1;
    `);
}
/** Only the two typed canonical fresh_cash writers may call this. Matching
 * existing cash/credit link must be exact and unique before immutable source.
 * No history scanning/backfill or fabricated purpose. */
export async function captureNewCashCreditSource(tx:Transaction,s:EmployeeExpenseScope,input:{
 ledgerEntryId:number;cashMoveId:number;kind:'employee_funding'|'tip';amount:number;actorUserId?:number|null;
}){
 const amountMinor=Math.round(input.amount*100);
 if(!Number.isSafeInteger(amountMinor)||amountMinor<=0||Math.abs(input.amount*100-amountMinor)>1e-6||
  !Number.isSafeInteger(input.actorUserId)||!input.actorUserId||input.actorUserId<=0)return reject('Invalid exact new employee credit');
 const center=input.kind==='employee_funding'?'employee-funding':'tip';
 const initial=await readFreshCreditInitialDebt(tx,s,amountMinor);
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId)
   .input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth).input('ledger',sql.Int,input.ledgerEntryId)
   .input('cash',sql.Int,input.cashMoveId).input('amount',sql.BigInt,amountMinor).input('kind',sql.NVarChar(32),input.kind)
   .input('center',sql.NVarChar(32),center).input('actor',sql.Int,input.actorUserId)
   .input('before',sql.BigInt,initial.beforeMinor).input('after',sql.BigInt,initial.afterMinor).input('debt',sql.BigInt,initial.debtAbsorbedMinor).query(`
   IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51491,'New employee credit requires existing transaction',1;
   INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
     OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID,InitialBalanceBeforeMinor,InitialBalanceAfterMinor,InitialDebtAbsorbedMinor)
   OUTPUT INSERTED.SourceSliceID
   SELECT @tenant,@branch,@emp,@month,l.ID,@amount,1,@amount,@kind,@center,l.ID,@branch,@month,@actor,@before,@after,@debt
   FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
   JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
   JOIN dbo.TblCashMove c WITH(UPDLOCK,HOLDLOCK) ON c.ID=l.CashMoveID AND c.BranchID=l.BranchID AND c.EmpID=l.EmpID
   JOIN dbo.TblExpINCat cat WITH(HOLDLOCK) ON cat.ExpINID=c.ExpINID AND cat.TenantId=@tenant AND cat.ExpINType=N'ايرادات'
   JOIN dbo.TblPaymentMethods pm WITH(HOLDLOCK) ON pm.PaymentID=c.PaymentMethodID AND pm.TenantId=@tenant
   WHERE l.ID=@ledger AND l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month AND l.EntryReason=@kind
     AND l.EntryDirection=N'credit' AND l.IsVoided=0 AND l.Amount*100=@amount AND l.CreatedByUserID=@actor
     AND l.RefType=N'TblCashMove' AND l.RefID=c.ID AND c.ID=@cash AND c.GrandTolal*100=@amount AND c.inOut=N'in' AND c.invType=N'ايرادات'
     AND CONVERT(date,c.invDate)=l.EntryDate AND ISNULL(c.IsReversed,0)=0 AND c.ReversalOfCashMoveId IS NULL
     AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove z WITH(HOLDLOCK) WHERE z.ReversalOfCashMoveId=c.ID)
     AND 1=(SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry z WITH(UPDLOCK,HOLDLOCK) WHERE z.CashMoveID=c.ID AND z.IsVoided=0);
   `);
 if(r.recordset.length!==1)return reject('New employee credit lacks exact cash linkage');
}

/** Called after the canonical monthly salary writer reported a fresh insert
 * in this same transaction. Exact typed noncash payroll proof; no historical
 * lookup/backfill or inferred attendance/ordinary purpose. */
export async function captureNewMonthlySalarySource(tx:Transaction,s:EmployeeExpenseScope,input:{
 amount:number;postingDate:string;actorUserId?:number|null;
}){
 const amountMinor=Math.round(input.amount*100);
 if(!Number.isSafeInteger(amountMinor)||amountMinor<=0||Math.abs(input.amount*100-amountMinor)>1e-6||
    !Number.isSafeInteger(input.actorUserId)||!input.actorUserId||input.actorUserId<=0)return reject('Invalid exact salary source');
 const initial=await readFreshCreditInitialDebt(tx,s,amountMinor);
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId)
  .input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth).input('date',sql.Date,input.postingDate)
  .input('amount',sql.BigInt,amountMinor).input('actor',sql.Int,input.actorUserId)
  .input('before',sql.BigInt,initial.beforeMinor).input('after',sql.BigInt,initial.afterMinor).input('debt',sql.BigInt,initial.debtAbsorbedMinor).query(`
  IF @@TRANCOUNT=0 OR XACT_STATE()<>1 THROW 51493,'New salary source requires existing transaction',1;
  DECLARE @entry int;
  IF (SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
    WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month AND l.EntryReason=N'monthly_salary' AND l.EntryDirection=N'credit'
      AND l.RefType=N'MonthlySalary:'+@month AND l.RefID=@emp AND l.IsVoided=0)<>1
    THROW 51494,'Salary credit identity is ambiguous',1;
  SELECT @entry=l.ID FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
    WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.PayrollMonth=@month AND l.EntryReason=N'monthly_salary' AND l.EntryDirection=N'credit'
     AND l.RefType=N'MonthlySalary:'+@month AND l.RefID=@emp AND l.IsVoided=0 AND l.Amount*100=@amount AND l.EntryDate=@date
     AND l.CreatedByUserID=@actor AND l.CashMoveID IS NULL AND l.AttendanceID IS NULL;
  IF @entry IS NULL THROW 51495,'Salary credit lacks exact noncash posting proof',1;
  INSERT dbo.EmployeeExpenseAllocationSource(TenantID,BranchID,EmpID,PayrollMonth,CreditLedgerEntryID,CreditMinor,Ordinal,OriginalSliceMinor,SourceKind,CostCenter,
   OriginCreditEntryID,OriginBranchID,OriginPayrollMonth,ActorUserID,InitialBalanceBeforeMinor,InitialBalanceAfterMinor,InitialDebtAbsorbedMinor)
  OUTPUT INSERTED.SourceSliceID
  VALUES(@tenant,@branch,@emp,@month,@entry,@amount,1,@amount,N'monthly_salary',N'ordinary-payroll',@entry,@branch,@month,@actor,@before,@after,@debt);
  `);
 if(r.recordset.length!==1)return reject('Salary source receipt missing');
}
