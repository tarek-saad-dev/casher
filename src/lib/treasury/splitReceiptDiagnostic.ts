/** Report-only legacy corroboration. Notes discover candidates; they never prove or classify a receipt. */
export function splitReceiptDiagnosticSql(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error('Missing scoped receipt IDs');
  const ids = Array.from({ length: count }, (_, i) => '@receipt' + i).join(',');
  return `
WITH s AS (
  SELECT MAX(CASE WHEN Name=N'SplitClearingMethodID' THEN TRY_CONVERT(int, Value) END) AS clearing,
         MAX(CASE WHEN Name=N'SplitIncomeCatID' THEN TRY_CONVERT(int, Value) END) AS income
  FROM dbo.TblSettingValues WHERE Name IN (N'SplitClearingMethodID', N'SplitIncomeCatID')
  HAVING COUNT(*)=2 AND COUNT(DISTINCT Name)=2
), selected AS (
  SELECT r.ID, r.invDate, r.invTime, r.BusinessDayID, r.ShiftMoveID, r.PaymentMethodID, r.GrandTolal, s.clearing,
    TRY_CONVERT(int, SUBSTRING(r.Notes, 14, CASE WHEN marker.pos BETWEEN 15 AND 24 THEN marker.pos-14 ELSE 0 END)) AS candidate
  FROM dbo.TblCashMove r CROSS JOIN s
  CROSS APPLY (SELECT CHARINDEX(N' - حساب التسوية إلى ', r.Notes) AS pos) marker
  JOIN dbo.TblPaymentMethods pm ON pm.PaymentID=r.PaymentMethodID AND pm.TenantId=@tenantId
  WHERE r.BranchID=@branchId AND r.ID IN (${ids}) AND r.ExpINID=s.income
    AND r.invType=N'ايرادات' AND r.inOut=N'in' AND r.GrandTolal>0
    AND r.PaymentMethodID<>s.clearing AND r.Notes LIKE N'تسوية فاتورة [1-9]% - حساب التسوية إلى _%'
    AND ISNULL(r.IsReversed,0)=0 AND r.ReversalOfCashMoveId IS NULL
)
SELECT r.ID AS receiptId, h.invID AS candidateInvoiceId, h.invType AS invoiceType,
       CONVERT(char(10), r.invDate, 23) AS receiptDate, r.PaymentMethodID AS methodId, r.GrandTolal AS amount,
       headers.matches AS headerCount, p.allocations AS allocationCount, p.total AS allocationTotal,
       sale.saleReceiptCount, CASE WHEN sale.saleReceiptCount=1 THEN sale.saleReceiptId END AS saleReceiptId,
       h.GrandTotal AS invoiceTotal, selectedAllocation.methodCount AS selectedMethodCount, selectedAllocation.methodTotal AS selectedMethodTotal,
       legs.incomingCount, legs.outgoingCount,
       CASE WHEN legs.outgoingCount=1 THEN legs.outgoingId END AS oppositeCandidateId,
       legs.reversalCount
FROM selected r
OUTER APPLY (SELECT COUNT(*) AS matches FROM dbo.TblinvServHead h
  WHERE h.invID=r.candidate AND h.invType IN (N'مبيعات',N'مبيعات بالكارت')
) headers
LEFT JOIN dbo.TblinvServHead h ON headers.matches=1 AND h.invID=r.candidate AND h.BranchID=@branchId
  AND h.PaymentMethodID=r.clearing AND CONVERT(date,h.invDate)=CONVERT(date,r.invDate) AND h.invType IN (N'مبيعات',N'مبيعات بالكارت')
OUTER APPLY (
  SELECT COUNT(*) AS saleReceiptCount, MAX(c.ID) AS saleReceiptId
  FROM dbo.TblCashMove c WHERE c.BranchID=@branchId AND c.invID=h.invID AND c.invType=h.invType
    AND c.inOut=N'in' AND c.PaymentMethodID=r.clearing AND c.GrandTolal=h.GrandTotal
    AND CONVERT(date,c.invDate)=CONVERT(date,r.invDate)
    AND ISNULL(c.IsReversed,0)=0 AND c.ReversalOfCashMoveId IS NULL
) sale
OUTER APPLY (
  SELECT COUNT(*) AS allocations, SUM(p.PayValue) AS total
  FROM dbo.TblinvServPayment p JOIN dbo.TblPaymentMethods pm
    ON pm.PaymentID=p.PaymentMethodID AND pm.TenantId=@tenantId
  WHERE p.invID=h.invID AND p.invType=h.invType
) p
OUTER APPLY (
  SELECT COUNT(*) AS methodCount, SUM(p.PayValue) AS methodTotal
  FROM dbo.TblinvServPayment p JOIN dbo.TblPaymentMethods pm
    ON pm.PaymentID=p.PaymentMethodID AND pm.TenantId=@tenantId
  WHERE p.invID=h.invID AND p.invType=h.invType AND p.PaymentMethodID=r.PaymentMethodID
) selectedAllocation
OUTER APPLY (
  SELECT COUNT(*) AS incomingCount
  FROM dbo.TblCashMove l
  WHERE l.BranchID=@branchId AND l.invDate=r.invDate AND l.invTime=r.invTime
    AND l.BusinessDayID=r.BusinessDayID AND l.ShiftMoveID=r.ShiftMoveID
    AND ABS(l.GrandTolal)=r.GrandTolal AND l.PaymentMethodID=r.PaymentMethodID
    AND l.inOut=N'in' AND ISNULL(l.IsReversed,0)=0 AND l.ReversalOfCashMoveId IS NULL
) incoming
OUTER APPLY (
  SELECT COUNT(*) AS outgoingCount, MAX(l.ID) AS outgoingId
  FROM dbo.TblCashMove l
  WHERE l.BranchID=@branchId AND l.invDate=r.invDate AND l.invTime=r.invTime
    AND l.BusinessDayID=r.BusinessDayID AND l.ShiftMoveID=r.ShiftMoveID
    AND ABS(l.GrandTolal)=r.GrandTolal AND l.PaymentMethodID=r.clearing
    AND l.inOut=N'out' AND ISNULL(l.IsReversed,0)=0 AND l.ReversalOfCashMoveId IS NULL
) outgoing
OUTER APPLY (
  SELECT COUNT(*) AS reversalCount
  FROM dbo.TblCashMove l
  WHERE l.BranchID=@branchId AND l.invDate=r.invDate AND l.invTime=r.invTime
    AND l.BusinessDayID=r.BusinessDayID AND l.ShiftMoveID=r.ShiftMoveID
    AND ABS(l.GrandTolal)=r.GrandTolal AND l.PaymentMethodID IN (r.clearing,r.PaymentMethodID)
    AND (ISNULL(l.IsReversed,0)<>0 OR l.ReversalOfCashMoveId IS NOT NULL)
) reversal
CROSS APPLY (
  SELECT incoming.incomingCount, outgoing.outgoingCount, outgoing.outgoingId, reversal.reversalCount
) legs;`;
}
