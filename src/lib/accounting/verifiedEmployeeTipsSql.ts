import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';

/** POS employee tips are employee credits, not shop revenue. A tag/name alone proves nothing. */
export function verifiedEmployeeTipSql(cash: 'cm' | 'CM', category: 'cat' | 'CAT'): string {
  return `(
    ${cash}.invType = N'ايرادات' AND ${cash}.inOut = N'in' AND ${cash}.GrandTolal > 0
    AND ${category}.CatName = N'تبس' AND ${category}.ExpINType = N'ايرادات'
    AND ${cash}.EmpID > 0 AND ${liveCashMovePredicate(cash)}
    AND EXISTS (
      SELECT 1 FROM dbo.TblEmp employee
      WHERE employee.EmpID = ${cash}.EmpID AND employee.TenantId = ${category}.TenantId
        AND EXISTS (SELECT 1 FROM dbo.Location loc
          WHERE loc.LegacyBranchId = ${cash}.BranchID AND loc.TenantId = employee.TenantId)
    )
    AND EXISTS (
      SELECT 1 FROM dbo.TblEmpLedgerEntry tip
      WHERE tip.CashMoveID = ${cash}.ID AND tip.EntryReason = N'tip' AND ISNULL(tip.IsVoided, 0) = 0
        AND tip.RefType = N'TblCashMove' AND tip.RefID = ${cash}.ID AND tip.EntryDirection = N'credit'
        AND tip.EmpID = ${cash}.EmpID AND tip.BranchID = ${cash}.BranchID
        AND tip.Amount = ${cash}.GrandTolal AND tip.EntryDate = CONVERT(date, ${cash}.invDate)
    )
    AND 1 = (
      SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry tipCount
      WHERE tipCount.CashMoveID = ${cash}.ID AND tipCount.EntryReason = N'tip' AND ISNULL(tipCount.IsVoided, 0) = 0
    )
  )`;
}
