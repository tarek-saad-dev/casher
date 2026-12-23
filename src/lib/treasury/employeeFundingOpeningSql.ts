// No financial writes. Emit complete original and optional reversal peer rows
// for the exact destination payroll month and authorized branch/tenant.
export const employeeFundingOpeningSql = `
WITH wanted AS (
  SELECT DISTINCT LOWER(CASE WHEN l.RefType LIKE N'%:reverse'
    THEN LEFT(l.RefType, LEN(l.RefType) - 8) ELSE l.RefType END) AS ref
  FROM dbo.TblEmpLedgerEntry l
  JOIN dbo.TblEmp e ON e.EmpID = l.EmpID AND e.TenantId = @tenantId
  WHERE l.BranchID = @branchId AND l.PayrollMonth = @month
    AND l.RefType LIKE N'MonthCarryover:%'
    AND ((l.EntryDirection = N'credit' AND l.RefType NOT LIKE N'%:reverse')
      OR (l.EntryDirection = N'debit' AND l.RefType LIKE N'%:reverse'))
)
SELECT TOP (2001) l.ID AS id, l.EmpID AS empId, l.BranchID AS branchId,
  l.RefType AS refType, l.PayrollMonth AS payrollMonth,
  CONVERT(char(10), l.EntryDate, 23) AS entryDate,
  l.EntryDirection AS entryDirection, l.EntryReason AS entryReason,
  l.Amount AS amount, l.CashMoveID AS cashMoveId, l.IsVoided AS isVoided
FROM dbo.TblEmpLedgerEntry l
JOIN dbo.TblEmp e ON e.EmpID = l.EmpID AND e.TenantId = @tenantId
WHERE l.BranchID = @branchId
  AND EXISTS (SELECT 1 FROM wanted w
    WHERE LOWER(l.RefType) IN (w.ref, w.ref + N':reverse'))
ORDER BY l.ID;
`;
