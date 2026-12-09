/** Shared SQL for incoming source and invoice detail. Only pass server-built filters; bind @branchId and @tenantId and every filter parameter. The first result retains per-day/payment totals for period reporting. */
export function treasuryIncomeBreakdownQuery(whereClause: string): string {
  return `
      SELECT
        CONVERT(date, cm.invDate) AS DayDate,
        cm.PaymentMethodID,
        SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END) AS Inflow,
        SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END) AS Outflow,
        COUNT(cm.ID) AS TxCount,
        cm.invType AS InvoiceType,
        CASE WHEN cm.inOut = N'in' AND (cm.invType IN (N'مبيعات', N'مبيعات بالكارت') OR cat.ExpINID IS NULL) THEN cm.invID END AS InvoiceId,
        cm.ExpINID AS CategoryId,
        cat.CatName AS CategoryName,
        cm.IsEmployeePayrollIncome AS PayrollIncome,
        employeeMap.TxnKind AS EmployeeTxnKind,
        employee.EmpID AS EmployeeId,
        employee.EmpName AS EmployeeName,
        CASE WHEN cm.inOut = N'in' AND NULLIF(LTRIM(RTRIM(cat.CatName)), N'') IS NULL
          AND (cm.invType NOT IN (N'مبيعات', N'مبيعات بالكارت') OR cm.invType IS NULL OR cm.invID IS NULL) THEN cm.ID END AS UnnamedMoveId
      FROM dbo.TblCashMove cm
      LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
      LEFT JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID
        AND cat.TenantId = @tenantId
      OUTER APPLY (
        SELECT TOP (1) m.TxnKind, m.EmpID
        FROM dbo.TblExpCatEmpMap m
        INNER JOIN dbo.TblEmp e ON e.EmpID = m.EmpID
          AND e.TenantId = @tenantId
        WHERE cm.inOut = N'in' AND m.ExpINID = cat.ExpINID AND m.IsActive = 1
        ORDER BY m.ID DESC
      ) employeeMap
      LEFT JOIN dbo.TblEmp employee ON employee.EmpID = COALESCE(NULLIF(cm.EmpID, 0), employeeMap.EmpID)
        AND employee.TenantId = @tenantId
      WHERE ${whereClause}
      GROUP BY CONVERT(date, cm.invDate), cm.PaymentMethodID, cm.invType,
        CASE WHEN cm.inOut = N'in' AND (cm.invType IN (N'مبيعات', N'مبيعات بالكارت') OR cat.ExpINID IS NULL) THEN cm.invID END,
        cm.ExpINID, cat.CatName, cm.IsEmployeePayrollIncome, employeeMap.TxnKind, employee.EmpID, employee.EmpName,
        CASE WHEN cm.inOut = N'in' AND NULLIF(LTRIM(RTRIM(cat.CatName)), N'') IS NULL
          AND (cm.invType NOT IN (N'مبيعات', N'مبيعات بالكارت') OR cm.invType IS NULL OR cm.invID IS NULL) THEN cm.ID END
      ORDER BY DayDate ASC, cm.PaymentMethodID ASC;

      -- Only invoice lines linked to actual incoming cash in the exact selected scope.
      -- EXISTS prevents payment-method and split-payment rows from multiplying lines.
      SELECT h.invType AS InvoiceType, h.invID AS InvoiceId,
        d.ID AS DetailId, d.ProID AS ProductId, p.ProName AS ProductName,
        COALESCE(NULLIF(LTRIM(RTRIM(d.ProType)), N''), p.ProType) AS ProductType,
        d.EmpID AS EmployeeId, e.EmpName AS EmployeeName,
        CASE WHEN ISNULL(d.SValue, 0) > 0 THEN ISNULL(d.SValue, 0) - ISNULL(d.DisVal, 0)
             ELSE ISNULL(d.Qty, 1) * ISNULL(d.SPrice, 0) - ISNULL(d.DisVal, 0) END AS LineNet
      FROM dbo.TblinvServHead h
      INNER JOIN dbo.TblinvServDetail d ON d.invID = h.invID AND d.invType = h.invType
      LEFT JOIN dbo.TblPro p ON p.ProID = d.ProID
        AND p.TenantId = @tenantId
      LEFT JOIN dbo.TblEmp e ON e.EmpID = d.EmpID
        AND e.TenantId = @tenantId
      WHERE h.BranchID = @branchId
        AND h.invType IN (N'مبيعات', N'مبيعات بالكارت')
        AND EXISTS (
          SELECT 1 FROM dbo.TblCashMove cm
          LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
          WHERE ${whereClause} AND cm.inOut = N'in' AND cm.invID = h.invID AND cm.invType = h.invType
        )
      ORDER BY h.invType, h.invID, d.ID;
    `;
}
