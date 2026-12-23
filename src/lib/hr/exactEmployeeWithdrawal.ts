import 'server-only';
import type { Request as SqlRequest } from 'mssql';
import { sql } from '@/lib/db';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';

import { exactEmployeeWithdrawalDebitSql, exactEmployeeWithdrawalMappingSql } from './exactEmployeeWithdrawalSql';

export async function resolveExactEmployeeWithdrawal(request: SqlRequest, tenantId: string, employeeId: number, lock = false) {
  const result = await request.input('tenantId', sql.UniqueIdentifier, tenantId).input('employeeId', sql.Int, employeeId)
    .query<{ categoryId: number; employeeName: string }>(exactEmployeeWithdrawalMappingSql(lock));
  return result.recordset.length === 1 ? result.recordset[0] : null;
}

export async function isExactEmployeeWithdrawalPosted(request: SqlRequest, input: {
  tenantId: string; branchId: number; employeeId: number; amount: number; categoryId: number; methodId: number; cashMoveId: number;
}) {
  if (liveCashMovePredicate('cm') === '1=1') return false;
  return (await request.input('tenantId', sql.UniqueIdentifier, input.tenantId)
    .input('branchId', sql.Int, input.branchId).input('employeeId', sql.Int, input.employeeId)
    .input('amount', sql.Decimal(12, 2), input.amount).input('categoryId', sql.Int, input.categoryId)
    .input('methodId', sql.Int, input.methodId).input('cashMoveId', sql.Int, input.cashMoveId)
    .query(exactEmployeeWithdrawalDebitSql())).recordset.length === 1;
}
