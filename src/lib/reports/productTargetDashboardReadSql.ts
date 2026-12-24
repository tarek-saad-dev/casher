import { separatedProductInvoiceSql } from './companyInvoiceScope';
// Optional read-only projection of ProductTargetLedgerPosting v1. Never use current purchase prices or identify a seller from the checkout operator.
export function productTargetDashboardReadSql(allocations = false) {
  return `
SELECT TOP (10001) h.invID, h.invType, CONVERT(date,h.invDate) AS businessDate, h.UserID AS operatorId, h.GrandTotal*100 AS invoiceNet
INTO #targetInvoices FROM dbo.TblinvServHead h
WHERE h.BranchID=@branchId AND h.invType=N'مبيعات' AND h.invDate>=@startDate AND h.invDate<DATEADD(day,1,@endDate)
  AND ${separatedProductInvoiceSql()}
  AND (SELECT COUNT_BIG(*) FROM dbo.Location WHERE LegacyBranchId=@branchId)=1
  AND EXISTS(SELECT 1 FROM dbo.Location WHERE LegacyBranchId=@branchId AND TenantId=@tenantId);
IF (SELECT COUNT(*) FROM #targetInvoices)>10000
BEGIN
  SELECT CAST(0 AS int) AS cohortCount, CAST(NULL AS decimal(19,0)) AS cohortNetMinor;
  RETURN;
END;
SELECT COUNT(*) AS cohortCount, CAST(SUM(invoiceNet) AS decimal(19,0)) AS cohortNetMinor
FROM #targetInvoices HAVING COUNT(*)=COUNT(invoiceNet);
SELECT p.PostingID,p.SellerEmpID,p.TenantID,p.BranchID,p.BusinessDate,p.PayrollMonth,p.EarnedMinor,p.NetMinor,
  CONVERT(nvarchar(255),emp.EmpName) AS sellerName
INTO #targetCredits
FROM #targetInvoices i
JOIN dbo.ProductTargetEarning e ON e.TenantID=@tenantId AND e.BranchID=@branchId AND e.InvType=i.invType
  AND e.InvID=i.invID AND e.BusinessDate=i.businessDate AND e.OperatorUserID=i.operatorId AND e.NetMinor=i.invoiceNet
JOIN dbo.ProductTargetLedgerPosting p ON p.TenantID=e.TenantID AND p.BranchID=e.BranchID AND p.InvType=e.InvType
  AND p.InvID=e.InvID AND p.SourceRequestID=e.RequestID AND p.SellerEmpID=e.SellerEmpID AND p.OperatorUserID=e.OperatorUserID
  AND p.ActorUserID=e.OperatorUserID AND p.BusinessDate=e.BusinessDate AND p.PostingDate=e.BusinessDate
  AND p.PayrollMonth=CONVERT(nvarchar(7),e.BusinessDate,126) AND p.NetMinor=e.NetMinor AND p.EarnedMinor=e.EarnedMinor
  AND p.SourceVersion=1 AND p.Kind=N'credit' AND p.OperationRequestID=e.RequestID AND p.OriginalPostingID IS NULL AND p.ReversalProofID IS NULL
JOIN dbo.TblEmp emp ON emp.EmpID=p.SellerEmpID AND emp.TenantId=p.TenantID
JOIN dbo.TblEmpLedgerEntry l ON l.ID=p.LedgerEntryID AND l.EmpID=p.SellerEmpID AND l.BranchID=p.BranchID
  AND l.EntryDate=p.PostingDate AND l.PayrollMonth=p.PayrollMonth AND l.Amount*100=p.EarnedMinor
  AND l.RefType=N'ProductTargetLedgerPosting' AND l.RefID=p.PostingID AND l.CashMoveID IS NULL AND l.IsVoided=0
  AND l.EntryReason=N'product_target' AND l.EntryDirection=N'credit'
WHERE p.EarnedMinor>0 AND p.NetMinor BETWEEN 0 AND 999999999999 AND p.EarnedMinor=(p.NetMinor+2)/5
  AND (SELECT COUNT_BIG(*) FROM dbo.TblinvServHead h WHERE h.invID=i.invID AND h.invType=i.invType)=1
  AND (SELECT COUNT_BIG(*) FROM dbo.ProductTargetEarning src WHERE src.TenantID=p.TenantID AND src.BranchID=p.BranchID
    AND src.InvType=p.InvType AND src.InvID=p.InvID)=1
  AND (SELECT COUNT_BIG(*) FROM dbo.ProductTargetLedgerPosting peer WHERE peer.TenantID=p.TenantID AND peer.BranchID=p.BranchID
    AND peer.InvType=p.InvType AND peer.InvID=p.InvID AND peer.Kind=N'credit')=1
  AND (SELECT COUNT_BIG(*) FROM dbo.TblEmp otherEmp WHERE otherEmp.EmpID=p.SellerEmpID AND otherEmp.TenantId=p.TenantID)=1
  AND (SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry peer WHERE peer.EmpID=p.SellerEmpID AND peer.BranchID=p.BranchID
    AND peer.RefType=N'ProductTargetLedgerPosting' AND peer.RefID=p.PostingID)=1
  AND NOT EXISTS(SELECT 1 FROM dbo.TblinvServDetail d WHERE d.invID=i.invID AND d.invType=i.invType AND ISNULL(d.ProType,N'')<>N'pro')
  AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting r WHERE r.OriginalPostingID=p.PostingID
    OR (r.TenantID=p.TenantID AND r.BranchID=p.BranchID AND r.InvType=p.InvType AND r.InvID=p.InvID AND r.Kind=N'reversal'))
  AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetEarningReversalProof r WHERE r.OriginalPostingID=p.PostingID
    OR (r.TenantID=p.TenantID AND r.BranchID=p.BranchID AND r.InvType=p.InvType AND r.InvID=p.InvID));
SELECT TOP (301) MAX(sellerName) AS sellerName, COUNT(*) AS invoiceCount,
  SUM(CAST(NetMinor AS decimal(19,0))) AS netMinor, SUM(CAST(EarnedMinor AS decimal(19,0))) AS earnedMinor
FROM #targetCredits GROUP BY SellerEmpID ORDER BY SUM(CAST(EarnedMinor AS decimal(19,0))) DESC,SellerEmpID;
${allocations ? ALLOCATION_SQL : ''}
DROP TABLE #targetCredits;
DROP TABLE #targetInvoices;
`;
}

const ALLOCATION_SQL = `
;WITH activeAllocation AS (
  SELECT a.* FROM dbo.ProductTargetPayoutAllocation a WHERE a.Kind=N'allocate'
    AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetPayoutAllocation r WHERE r.OriginalAllocationID=a.AllocationID AND r.Kind=N'reverse'
       AND r.TenantID=a.TenantID AND r.BranchID=a.BranchID AND r.SellerEmpID=a.SellerEmpID AND r.PayrollMonth=a.PayrollMonth
 AND r.CreditPostingID=a.CreditPostingID AND r.PayoutLedgerEntryID=a.PayoutLedgerEntryID AND r.AmountMinor=a.AmountMinor
 AND r.OperationRequestID<>a.OperationRequestID)
), proof AS (
 SELECT a.AllocationID,a.AmountMinor,a.CreditPostingID,a.PayoutLedgerEntryID,p.EarnedMinor, p.PostingID AS verifiedPosting,
  CASE WHEN a.TenantID=p.TenantID AND a.BranchID=p.BranchID AND a.SellerEmpID=p.SellerEmpID AND a.PayrollMonth=p.PayrollMonth
    AND a.OriginalAllocationID IS NULL AND a.AmountMinor BETWEEN 1 AND 999999999999 AND cashProof.matches=1
    AND NOT EXISTS (SELECT 1 FROM dbo.ProductTargetPayoutAllocation r WHERE r.OriginalAllocationID=a.AllocationID)
    THEN 1 ELSE 0 END AS verifiedAllocation, cashProof.payoutMinor
 FROM activeAllocation a
 JOIN dbo.ProductTargetLedgerPosting orig ON orig.PostingID=a.CreditPostingID
 LEFT JOIN #targetCredits p ON p.PostingID=a.CreditPostingID
 OUTER APPLY (
  SELECT COUNT_BIG(*) AS matches, MAX(l.Amount*100) AS payoutMinor
  FROM dbo.TblEmpLedgerEntry l
  JOIN dbo.TblCashMove cm ON cm.ID=l.CashMoveID AND cm.BranchID=l.BranchID
  JOIN dbo.TblExpINCat cat ON cat.ExpINID=cm.ExpINID AND cat.TenantId=p.TenantID AND cat.ExpINType=N'مصروفات'
  JOIN dbo.TblPaymentMethods pm ON pm.PaymentID=cm.PaymentMethodID AND pm.TenantId=p.TenantID
  WHERE l.ID=a.PayoutLedgerEntryID AND l.EmpID=p.SellerEmpID AND l.BranchID=p.BranchID AND l.PayrollMonth=p.PayrollMonth
    AND l.EntryDate>=p.BusinessDate AND l.IsVoided=0 AND l.EntryDirection=N'debit' AND l.EntryReason IN(N'advance',N'payout')
    AND l.RefType=N'TblCashMove' AND l.RefID=l.CashMoveID AND cm.invType=N'مصروفات' AND cm.inOut=N'out'
    AND cm.GrandTolal=l.Amount AND cm.GrandTolal>0 AND CONVERT(date,cm.invDate)=l.EntryDate
    AND ISNULL(cm.IsReversed,0)=0 AND cm.ReversalOfCashMoveId IS NULL
    AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove r WHERE r.ReversalOfCashMoveId=cm.ID)
    AND (SELECT COUNT(DISTINCT m.EmpID) FROM dbo.TblExpCatEmpMap m WHERE m.ExpINID=cm.ExpINID AND m.TxnKind=N'advance' AND m.IsActive=1)=1
    AND EXISTS(SELECT 1 FROM dbo.TblExpCatEmpMap m WHERE m.ExpINID=cm.ExpINID AND m.EmpID=l.EmpID AND m.TxnKind=N'advance' AND m.IsActive=1)
 ) cashProof
 WHERE orig.TenantID=@tenantId AND orig.BranchID=@branchId AND orig.BusinessDate BETWEEN @startDate AND @endDate
), checks AS (
 SELECT 1 AS invalid FROM proof WHERE verifiedPosting IS NULL OR verifiedAllocation<>1
 UNION ALL SELECT 1 FROM proof GROUP BY CreditPostingID HAVING SUM(CAST(AmountMinor AS decimal(19,0)))>MAX(EarnedMinor)
 UNION ALL SELECT 1 FROM proof p WHERE (SELECT SUM(CAST(a.AmountMinor AS decimal(19,0))) FROM activeAllocation a
   WHERE a.PayoutLedgerEntryID=p.PayoutLedgerEntryID)>p.payoutMinor
 UNION ALL SELECT 1 FROM dbo.ProductTargetPayoutAllocation r
 JOIN dbo.ProductTargetLedgerPosting p ON p.PostingID=r.CreditPostingID
 WHERE r.Kind=N'reverse' AND p.TenantID=@tenantId AND p.BranchID=@branchId AND p.BusinessDate BETWEEN @startDate AND @endDate
  AND NOT EXISTS (SELECT 1 FROM dbo.ProductTargetPayoutAllocation a WHERE a.AllocationID=r.OriginalAllocationID
    AND a.Kind=N'allocate' AND a.OriginalAllocationID IS NULL  AND r.TenantID=a.TenantID AND r.BranchID=a.BranchID AND r.SellerEmpID=a.SellerEmpID AND r.PayrollMonth=a.PayrollMonth
 AND r.CreditPostingID=a.CreditPostingID AND r.PayoutLedgerEntryID=a.PayoutLedgerEntryID AND r.AmountMinor=a.AmountMinor
 AND r.OperationRequestID<>a.OperationRequestID)
)
SELECT CASE WHEN EXISTS(SELECT 1 FROM checks) THEN 1 ELSE 0 END AS underReview,
  (SELECT SUM(CAST(AmountMinor AS decimal(19,0))) FROM proof WHERE verifiedAllocation=1) AS paidMinor;
`;
