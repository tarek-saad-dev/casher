import { separatedProductInvoiceSql } from './companyInvoiceScope';

/** One temporary, branch-scoped invoice cohort for totals and page rows. */
export const PRODUCT_REPORT_SQL = `
SELECT h.invID AS invoiceId, h.invType AS invoiceType, CONVERT(char(10), h.invDate, 23) AS invoiceDate,
  CAST(ISNULL(h.GrandTotal, 0) AS decimal(19,2)) AS amount
INTO #productReportInvoices
FROM dbo.TblinvServHead h
WHERE h.BranchID = @branchId AND h.invType = N'مبيعات'
  AND h.invDate >= @startDate AND h.invDate < DATEADD(day, 1, @endDate)
  AND ${separatedProductInvoiceSql()};
SELECT COUNT(*) AS invoiceCount, ISNULL(SUM(amount), 0) AS total
FROM #productReportInvoices;
SELECT invoiceId, invoiceDate, amount FROM #productReportInvoices
ORDER BY invoiceDate DESC, invoiceId DESC
OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY;
-- Details have no branch key. Fail closed for a duplicate typed invoice header
-- instead of assigning the same units to both branches.
SELECT
  (SELECT COUNT(*) FROM #productReportInvoices i
    WHERE (SELECT COUNT(*) FROM dbo.TblinvServHead h
      WHERE h.invID = i.invoiceId AND h.invType = i.invoiceType) <> 1) AS ambiguousInvoiceCount,
  ISNULL(SUM(CASE WHEN d.ProID IS NULL OR d.ProID <= 0 OR d.Qty IS NULL OR d.Qty <= 0 THEN 1 ELSE 0 END), 0)
    AS unresolvedLineCount,
  ISNULL(SUM(CAST(d.Qty AS decimal(19,3))), 0) AS units
FROM #productReportInvoices i
JOIN dbo.TblinvServDetail d ON d.invID = i.invoiceId AND d.invType = i.invoiceType;
WITH productUnits AS (
  SELECT TOP (20) d.ProID AS productId, SUM(CAST(d.Qty AS decimal(19,3))) AS units
  FROM #productReportInvoices i
  JOIN dbo.TblinvServDetail d ON d.invID = i.invoiceId AND d.invType = i.invoiceType
  WHERE d.ProID > 0 AND d.Qty > 0
  GROUP BY d.ProID
  ORDER BY SUM(CAST(d.Qty AS decimal(19,3))) DESC, d.ProID
)
SELECT u.productId, u.units, label.productName
FROM productUnits u
OUTER APPLY (
  SELECT CASE WHEN COUNT(*) = 1 THEN MAX(CONVERT(nvarchar(255), p.ProName)) END AS productName
  FROM dbo.TblPro p
  WHERE p.ProID = u.productId AND EXISTS (
    SELECT 1 FROM dbo.Location l
    WHERE l.LegacyBranchId = @branchId AND l.TenantId = p.TenantId
      AND NOT EXISTS (SELECT 1 FROM dbo.Location other
        WHERE other.LegacyBranchId = @branchId AND other.TenantId <> l.TenantId)
  )
) label
ORDER BY u.units DESC, u.productId;
DROP TABLE #productReportInvoices;
`;
