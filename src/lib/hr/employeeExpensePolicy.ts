import 'server-only';
import { getPool, sql } from '@/lib/db';
import type { Request, Transaction } from 'mssql';
import { employeeExpensePolicyReadSql, employeeExpensePolicyWriteSql, expensePolicyMappedEmployeesSql } from './employeeExpensePolicySql';

export const EMPLOYEE_EXPENSE_BLOCKED = 'هذا الموظف غير مسموح له بالمصروفات';
export class EmployeeExpensePolicyError extends Error {
  constructor(message: string, readonly statusCode: 404 | 409 | 503 = 409) {
    super(message);
    this.name='EmployeeExpensePolicyError';
  }
}
export type EmployeeExpensePolicy = { employeeId: number; allowExpenses: boolean; updatedAt: Date | string | null; updatedByUserId: number | null };
type Requester = { request: () => Request };

function unavailable(): EmployeeExpensePolicyError {
  return new EmployeeExpensePolicyError('تعذر التحقق من سياسة مصروفات الموظف. لم يتم تسجيل مصروف جديد.',503);
}

export async function readEmployeeExpensePolicy(db: Requester, tenantId: string, employeeId: number, lock=false): Promise<EmployeeExpensePolicy> {
  let rows;
  try {
    const result = await db.request().input('tenantId',sql.UniqueIdentifier,tenantId).input('employeeId',sql.Int,employeeId)
      .query(employeeExpensePolicyReadSql(lock));
    rows=result.recordset;
  } catch(error) {
    if ([208,207].includes(Number((error as {number?:number})?.number))) throw unavailable();
    throw error;
  }
  if(rows.length!==1) throw new EmployeeExpensePolicyError('الموظف غير موجود',404);
  const row=rows[0];
  if(Number(row.employeeId)!==employeeId) throw unavailable();
  if(row.allowExpenses!==true&&row.allowExpenses!==false&&row.allowExpenses!==1&&row.allowExpenses!==0) throw unavailable();
  return {employeeId:Number(row.employeeId),allowExpenses:row.allowExpenses===true||row.allowExpenses===1,
    updatedAt:row.updatedAt??null,updatedByUserId:row.updatedByUserId==null?null:Number(row.updatedByUserId)};
}

export async function assertEmployeeExpenseAllowed(tx: Transaction, tenantId: string, employeeId: number): Promise<void> {
  const policy=await readEmployeeExpensePolicy({request:()=>new sql.Request(tx)},tenantId,employeeId,true);
  if(!policy.allowExpenses) throw new EmployeeExpensePolicyError(EMPLOYEE_EXPENSE_BLOCKED);
}

/** Call within the same monetary transaction, after obtaining a replay decision. */
export async function assertEmployeeExpenseCategoryAllowed(tx: Transaction, tenantId: string, categoryId: number, explicitEmployeeId?: number): Promise<void> {
  const mapped=await new sql.Request(tx).input('tenantId',sql.UniqueIdentifier,tenantId).input('categoryId',sql.Int,categoryId)
    .query(expensePolicyMappedEmployeesSql);
  // Normal shop expense categories have no employee mapping. Never apply employee policy to them.
  const ids=new Set<number>(mapped.recordset.map((r:{employeeId:number})=>Number(r.employeeId)));
  if(explicitEmployeeId!=null) ids.add(explicitEmployeeId);
  for(const id of [...ids].sort((a,b)=>a-b)) {
    if(!Number.isSafeInteger(id)||id<=0) throw unavailable();
    await assertEmployeeExpenseAllowed(tx,tenantId,id);
  }
}

export async function saveEmployeeExpensePolicy(tenantId: string, employeeId: number, allowExpenses: boolean, actorUserId: number): Promise<EmployeeExpensePolicy> {
  const pool=await getPool();
  const tx=new sql.Transaction(pool);
  await tx.begin();
  try {
    // Expense posting and policy toggles hold the same employee row lock.
    const request=()=>new sql.Request(tx);
    await readEmployeeExpensePolicy({request},tenantId,employeeId,true);
    await request().input('tenantId',sql.UniqueIdentifier,tenantId).input('employeeId',sql.Int,employeeId)
      .input('allowExpenses',sql.Bit,allowExpenses).input('actorUserId',sql.Int,actorUserId).query(employeeExpensePolicyWriteSql);
    const result=await readEmployeeExpensePolicy({request},tenantId,employeeId,true);
    await tx.commit();
    return result;
  } catch(error) {
    await tx.rollback().catch(()=>undefined);
    throw error;
  }
}
