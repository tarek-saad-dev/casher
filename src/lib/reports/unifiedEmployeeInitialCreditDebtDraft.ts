import 'server-only';
import type { Transaction } from 'mssql';
import {sql} from '@/lib/db';
import type {EmployeeExpenseScope} from './unifiedEmployeeExpenseAllocation';
import type {ProductPosting,ProductTargetScope} from '@/lib/services/productTargetLedgerService';
const fail=(m:string):never=>{throw new Error(m);};
const minor=(v:unknown,signed=false)=>{const n=Number(v);if(v===null||v===undefined||!Number.isSafeInteger(n)||(!signed&&n<0))return fail('Invalid exact initial credit debt');return n;};
export function initialCreditDebt(before:number,after:number,credit:number){
 const b=minor(before,true),a=minor(after,true),c=minor(credit);
 if(c<=0||!Number.isSafeInteger(b+c)||a!==b+c)return fail('Credit does not reconcile to actual before/after balance');
 return{beforeMinor:b,afterMinor:a,debtAbsorbedMinor:Math.min(c,Math.max(0,-b))};
}
export function verifyInitialCreditDebt(input:{before:unknown;after:unknown;debt:unknown;creditMinor:number}){
 const debt=minor(input.debt);
 if(input.before===null&&input.after===null){if(debt!==0)return fail('Initial debt lacks exact proof');return debt;}
 const r=initialCreditDebt(minor(input.before,true),minor(input.after,true),input.creditMinor);
 if(r.debtAbsorbedMinor!==debt)return fail('Initial credit debt amount changed');
 return debt;
}
/** Only a freshly inserted, exactly typed credit in caller transaction can
 * invoke this. The caller has verified single new credit amount/identity.
 * Derive its immediately-before balance from the current locked actual ledger
 * and that exact positive credit; no extra debit/credit or cash movement. */
export async function readFreshCreditInitialDebt(tx:Transaction,s:EmployeeExpenseScope,creditMinor:number){
 const q=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,s.employeeId).input('month',sql.Char(7),s.payrollMonth).query(`
  SELECT COALESCE(SUM(CASE WHEN l.EntryDirection=N'credit' THEN CONVERT(decimal(38,0),l.Amount*100)
   WHEN l.EntryDirection=N'debit' THEN -CONVERT(decimal(38,0),l.Amount*100) ELSE 0 END),0) BalanceMinor,
   COALESCE(SUM(CASE WHEN l.EntryDirection IS NULL OR l.EntryDirection NOT IN(N'credit',N'debit') OR l.Amount IS NULL OR l.Amount<0 OR l.Amount*100<>TRY_CONVERT(bigint,l.Amount*100) THEN 1 ELSE 0 END),0) InvalidCount
  FROM dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=l.EmpID AND e.TenantId=@tenant
  WHERE l.BranchID=@branch AND l.EmpID=@emp AND l.IsVoided=0 AND(l.PayrollMonth=@month OR(l.PayrollMonth IS NULL AND l.EntryDate>=CONVERT(date,@month+N'-01') AND l.EntryDate<DATEADD(month,1,CONVERT(date,@month+N'-01'))));`);
 if(q.recordset.length!==1||minor(q.recordset[0].InvalidCount)!==0)return fail('Invalid exact initial credit ledger balance');
 const after=minor(q.recordset[0].BalanceMinor,true);
 return initialCreditDebt(after-creditMinor,after,creditMinor);
}
/** Original product posting debt offset is not another claim, payout or P&L
 * expense. Legacy posting without newly captured source has no proven offset. */
export async function readProvenInitialProductDebt(tx:Transaction,s:ProductTargetScope,p:ProductPosting){
 const q=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,s.tenantId).input('branch',sql.Int,s.branchId).input('emp',sql.Int,p.SellerEmpID)
  .input('month',sql.Char(7),p.PayrollMonth).input('ledger',sql.Int,p.LedgerEntryID).query(`
  SELECT TOP(2) OriginalSliceMinor,CreditMinor,InitialBalanceBeforeMinor,InitialBalanceAfterMinor,InitialDebtAbsorbedMinor
  FROM dbo.EmployeeExpenseAllocationSource WITH(UPDLOCK,HOLDLOCK)
  WHERE TenantID=@tenant AND BranchID=@branch AND EmpID=@emp AND PayrollMonth=@month AND CreditLedgerEntryID=@ledger
    AND SourceKind=N'product_target' AND CostCenter=N'retail-product' AND OriginCreditEntryID=@ledger AND OriginBranchID=@branch AND OriginPayrollMonth=@month AND ParentTransferLineID IS NULL;`);
 if(!q.recordset.length)return 0;
 const row=q.recordset[0];
 if(q.recordset.length!==1||minor(row.OriginalSliceMinor)!==p.EarnedMinor||minor(row.CreditMinor)!==p.EarnedMinor)return fail('Product initial source identity mismatch');
 return verifyInitialCreditDebt({before:row.InitialBalanceBeforeMinor,after:row.InitialBalanceAfterMinor,debt:row.InitialDebtAbsorbedMinor,creditMinor:p.EarnedMinor});
}
