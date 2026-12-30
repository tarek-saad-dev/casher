import 'server-only';
import type { Transaction } from 'mssql';
import {sql} from '@/lib/db';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from './unifiedEmployeeExpenseDraftPolicy';
/** Direct edit/hard-delete cannot discard immutable source evidence. Future
 * authorized route must call the coordinated reversal instead; existing
 * behavior unchanged while the incomplete draft is fixed OFF. */
export async function assertNoDirectUnifiedExpenseMutation(tx:Transaction,cashMoveId:number){
 if(!UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE)return;
 return assertNoDirectUnifiedExpenseMutationDraft(tx,cashMoveId);
}
export async function assertNoDirectUnifiedExpenseMutationDraft(tx:Transaction,cashMoveId:number){
 const r=await new sql.Request(tx).input('cash',sql.Int,cashMoveId).query(`
   SELECT TOP(1) 1 AS Protected WHERE EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE CashMoveID=@cash)
   OR EXISTS(SELECT 1 FROM dbo.EmployeeExpenseAllocationSource s WITH(UPDLOCK,HOLDLOCK)
    JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK) ON l.ID=s.CreditLedgerEntryID AND l.BranchID=s.BranchID AND l.EmpID=s.EmpID
    WHERE l.CashMoveID=@cash OR(l.RefType=N'TblCashMove' AND l.RefID=@cash));`);
 if(r.recordset.length)throw Error('الحركة مرتبطة بمصدر أو توزيع مستحقات مثبت؛ يلزم عكس العملية بالكامل');
}
