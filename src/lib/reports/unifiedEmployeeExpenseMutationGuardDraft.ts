import 'server-only';
import type { Transaction } from 'mssql';
import {sql} from '@/lib/db';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from './unifiedEmployeeExpenseDraftPolicy';
/** Direct edit/hard-delete cannot discard immutable source evidence. Future
 * authorized route must call the coordinated reversal instead; existing
 * behavior unchanged while the incomplete draft is fixed OFF. */
export async function assertNoDirectUnifiedExpenseMutation(tx:Transaction,cashMoveId:number){
 if(!UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE)return;
 const r=await new sql.Request(tx).input('cash',sql.Int,cashMoveId).query(`
   SELECT TOP(1) EventID FROM dbo.EmployeeExpenseAllocationEvent WITH(UPDLOCK,HOLDLOCK) WHERE CashMoveID=@cash;`);
 if(r.recordset.length)throw Error('المصروف مرتبط بتوزيع مستحقات مثبت؛ يلزم عكس العملية بالكامل');
}
