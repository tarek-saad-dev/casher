import { separatedProductInvoiceSql } from './companyInvoiceScope';

/** One temporary, branch-scoped invoice cohort for totals and page rows. */
export const PRODUCT_REPORT_SQL = `
SELECT h.invID AS invoiceId, CONVERT(char(10), h.invDate, 23) AS invoiceDate,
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
DROP TABLE #productReportInvoices;
`;
