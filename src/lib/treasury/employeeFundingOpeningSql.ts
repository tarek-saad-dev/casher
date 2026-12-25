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

/** Exact product opening moves only. Missing schema emits no inferred amounts.
 * Immutable origin and both typed ledger legs must match; malformed links are
 * returned as review, not silently filtered out. */
export const productClaimFundingOpeningSql = `
IF OBJECT_ID(N'dbo.ProductTargetClaimRollover',N'U') IS NULL
BEGIN
 SELECT CAST(NULL AS int) AS moveId WHERE 1=0;
 SELECT 0 AS present,COUNT(*) AS typedCount FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenantId
 WHERE l.BranchID=@branchId AND l.PayrollMonth=@month AND l.RefType=N'ProductTargetClaimRollover:destination';
END
ELSE
 EXEC sys.sp_executesql N'
SELECT TOP(2001) m.MoveID AS moveId,m.TenantID AS tenantId,m.BranchID AS branchId,m.SellerEmpID AS empId,m.CreditPostingID AS creditPostingId,
 m.SourceMonth AS sourceMonth,m.DestinationMonth AS destinationMonth,m.AmountMinor AS amountMinor,m.Kind AS kind,m.OriginalMoveID AS originalMoveId,
 CASE WHEN s.ID IS NOT NULL AND d.ID IS NOT NULL AND e.RequestID IS NOT NULL AND originalLedger.ID IS NOT NULL
 AND (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry z WHERE z.RefType IN(N''ProductTargetClaimRollover:source'',N''ProductTargetClaimRollover:destination'') AND z.RefID=m.MoveID)=2
 AND m.AmountMinor<=p.EarnedMinor AND (m.Kind=N''reverse'' OR NOT EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting undo WHERE undo.OriginalPostingID=p.PostingID AND undo.Kind=N''reversal'' AND NOT EXISTS(SELECT 1 FROM dbo.ProductTargetClaimRollover reverseMove WHERE reverseMove.OriginalMoveID=m.MoveID)))
 THEN 1 ELSE 0 END AS proof
FROM dbo.ProductTargetClaimRollover m
JOIN dbo.TblEmp emp ON emp.EmpID=m.SellerEmpID AND emp.TenantId=@tenant
LEFT JOIN dbo.ProductTargetLedgerPosting p ON p.PostingID=m.CreditPostingID AND p.TenantID=m.TenantID AND p.BranchID=m.BranchID AND p.SellerEmpID=m.SellerEmpID AND p.Kind=N''credit'' AND p.PayrollMonth<=m.SourceMonth
LEFT JOIN dbo.ProductTargetEarning e ON e.TenantID=p.TenantID AND e.BranchID=p.BranchID AND e.InvType=p.InvType AND e.InvID=p.InvID AND e.RequestID=p.SourceRequestID AND e.SellerEmpID=p.SellerEmpID AND e.BusinessDate=p.BusinessDate AND e.NetMinor=p.NetMinor AND e.EarnedMinor=p.EarnedMinor
LEFT JOIN dbo.TblEmpLedgerEntry originalLedger ON originalLedger.ID=p.LedgerEntryID AND originalLedger.EmpID=p.SellerEmpID AND originalLedger.BranchID=p.BranchID AND originalLedger.PayrollMonth=p.PayrollMonth AND originalLedger.EntryDate=p.PostingDate AND originalLedger.Amount*100=p.EarnedMinor AND originalLedger.EntryDirection=N''credit'' AND originalLedger.EntryReason=N''product_target'' AND originalLedger.RefType=N''ProductTargetLedgerPosting'' AND originalLedger.RefID=p.PostingID AND originalLedger.CashMoveID IS NULL AND originalLedger.IsVoided=0
LEFT JOIN dbo.TblEmpLedgerEntry s ON s.ID=m.SourceEntryID AND s.EmpID=m.SellerEmpID AND s.BranchID=m.BranchID AND s.PayrollMonth=m.SourceMonth AND s.EntryDate=EOMONTH(TRY_CONVERT(date,m.SourceMonth+N''-01'')) AND s.Amount*100=m.AmountMinor AND s.EntryDirection=CASE m.Kind WHEN N''move'' THEN N''debit'' ELSE N''credit'' END AND s.EntryReason=N''settlement'' AND s.RefType=N''ProductTargetClaimRollover:source'' AND s.RefID=m.MoveID AND s.CashMoveID IS NULL AND s.AttendanceID IS NULL AND s.IsVoided=0
LEFT JOIN dbo.TblEmpLedgerEntry d ON d.ID=m.DestinationEntryID AND d.EmpID=m.SellerEmpID AND d.BranchID=m.BranchID AND d.PayrollMonth=m.DestinationMonth AND d.EntryDate=TRY_CONVERT(date,m.DestinationMonth+N''-01'') AND d.Amount*100=m.AmountMinor AND d.EntryDirection=CASE m.Kind WHEN N''move'' THEN N''credit'' ELSE N''debit'' END AND d.EntryReason=N''settlement'' AND d.RefType=N''ProductTargetClaimRollover:destination'' AND d.RefID=m.MoveID AND d.CashMoveID IS NULL AND d.AttendanceID IS NULL AND d.IsVoided=0
WHERE m.TenantID=@tenant AND m.BranchID=@branch AND m.DestinationMonth=@month
ORDER BY m.MoveID;
SELECT 1 AS present,COUNT(*) AS typedCount FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
WHERE l.BranchID=@branch AND l.PayrollMonth=@month AND l.RefType=N''ProductTargetClaimRollover:destination'';',N'@tenant uniqueidentifier,@branch int,@month nvarchar(7)',@tenant=@tenantId,@branch=@branchId,@month=@month;
`;
