import 'server-only';
import { sql } from '@/lib/db';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';

export const exactEmployeeWithdrawalMappingSql = (lock: boolean) => `
  SELECT TOP (2) map.ExpINID AS categoryId, e.EmpName AS employeeName
  FROM dbo.TblExpCatEmpMap map ${lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''}
  JOIN dbo.TblExpINCat cat ON cat.ExpINID = map.ExpINID AND cat.TenantId = @tenantId AND cat.ExpINType = N'مصروفات'
  JOIN dbo.TblEmp e ON e.EmpID = map.EmpID AND e.TenantId = @tenantId
  WHERE map.EmpID = @employeeId AND map.TxnKind = N'advance' AND map.IsActive = 1
    AND 1 = (SELECT COUNT(*) FROM dbo.TblExpCatEmpMap employeeMap ${lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''}
      JOIN dbo.TblExpINCat choice ON choice.ExpINID = employeeMap.ExpINID AND choice.TenantId = @tenantId AND choice.ExpINType = N'مصروفات'
      WHERE employeeMap.EmpID = @employeeId AND employeeMap.TxnKind = N'advance' AND employeeMap.IsActive = 1)
    AND 1 = (SELECT COUNT(*) FROM dbo.TblExpCatEmpMap other ${lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''}
      WHERE other.ExpINID = map.ExpINID AND other.TxnKind = N'advance' AND other.IsActive = 1);
`;

export async function resolveExactEmployeeWithdrawal(request: sql.Request, tenantId: string, employeeId: number, lock = false) {
  const result = await request.input('tenantId', sql.UniqueIdentifier, tenantId).input('employeeId', sql.Int, employeeId)
    .query<{ categoryId: number; employeeName: string }>(exactEmployeeWithdrawalMappingSql(lock));
  return result.recordset.length === 1 ? result.recordset[0] : null;
}

export const exactEmployeeWithdrawalDebitSql = () => `
  SELECT TOP (2) l.ID
  FROM dbo.TblEmpLedgerEntry l WITH (UPDLOCK,HOLDLOCK)
  JOIN dbo.TblCashMove cm ON cm.ID = l.CashMoveID AND cm.ID = @cashMoveId
  JOIN dbo.TblEmp e ON e.EmpID = l.EmpID AND e.TenantId = @tenantId
  WHERE cm.BranchID = @branchId AND cm.ExpINID = @categoryId AND cm.PaymentMethodID = @methodId
    AND cm.GrandTolal = @amount AND cm.inOut = N'out' AND cm.invType = N'مصروفات'
    AND ${liveCashMovePredicate('cm')}
    AND l.EmpID = @employeeId AND l.BranchID = @branchId AND l.Amount = @amount
    AND l.EntryDate = CONVERT(date, cm.invDate) AND l.IsVoided = 0
    AND l.EntryReason = N'advance' AND l.EntryDirection = N'debit'
    AND l.RefType = N'TblCashMove' AND l.RefID = cm.ID
    AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry other WITH (UPDLOCK,HOLDLOCK)
        WHERE other.CashMoveID = cm.ID AND other.IsVoided = 0);
`;

export async function isExactEmployeeWithdrawalPosted(request: sql.Request, input: {
  tenantId: string; branchId: number; employeeId: number; amount: number; categoryId: number; methodId: number; cashMoveId: number;
}) {
  if (liveCashMovePredicate('cm') === '1=1') return false;
  return (await request.input('tenantId', sql.UniqueIdentifier, input.tenantId)
    .input('branchId', sql.Int, input.branchId).input('employeeId', sql.Int, input.employeeId)
    .input('amount', sql.Decimal(12, 2), input.amount).input('categoryId', sql.Int, input.categoryId)
    .input('methodId', sql.Int, input.methodId).input('cashMoveId', sql.Int, input.cashMoveId)
    .query(exactEmployeeWithdrawalDebitSql())).recordset.length === 1;
}
