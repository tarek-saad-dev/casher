/** Read-only: source earning verifies the posting; only linked ledger amounts affect totals. */
export const productTargetLedgerReaderCapabilitySql = `
SELECT CASE WHEN OBJECT_ID(N'dbo.ProductTargetLedgerPosting',N'U') IS NOT NULL
 AND OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NOT NULL
 AND OBJECT_ID(N'dbo.ProductTargetEarningReversalProof',N'U') IS NOT NULL
 AND EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblEmpLedgerEntry')
   AND name=N'CK_ProductTargetLedgerReasonBinding' AND is_disabled=0 AND is_not_trusted=0)
 THEN 1 ELSE 0 END AS available;`;

export function productTargetLedgerReadSql(branchIds: readonly number[]) {
  if (!branchIds.length || branchIds.length>100 || new Set(branchIds).size!==branchIds.length ||
      branchIds.some(id=>!Number.isSafeInteger(id)||id<1||id>2147483647)) throw new Error('Invalid report branch scope');
  const branches=branchIds.map((_,i)=>'@productBranch'+i).join(',');
  return `
  SELECT l.EmpID AS empId,l.BranchID AS branchId,
    SUM(CASE WHEN e.RequestID IS NOT NULL AND (p.Kind=N'credit' OR proof.ProofID IS NOT NULL)
      THEN CASE WHEN l.EntryDirection=N'credit' THEN p.EarnedMinor ELSE -p.EarnedMinor END ELSE 0 END) AS netMinor,
    SUM(CASE WHEN e.RequestID IS NULL OR (p.Kind=N'reversal' AND proof.ProofID IS NULL) THEN 1 ELSE 0 END) AS invalidCount
  FROM dbo.TblEmpLedgerEntry l
  JOIN dbo.TblEmp emp ON emp.EmpID=l.EmpID AND emp.TenantId=@tenantId
  LEFT JOIN dbo.ProductTargetLedgerPosting p ON p.LedgerEntryID=l.ID AND p.TenantID=@tenantId AND p.BranchID=l.BranchID
    AND p.SellerEmpID=l.EmpID AND p.PostingID=l.RefID AND p.PostingDate=l.EntryDate AND p.PayrollMonth=l.PayrollMonth
    AND p.SourceVersion=1 AND p.EarnedMinor>0 AND CONVERT(decimal(18,2),p.EarnedMinor/100.0)=l.Amount
    AND l.RefType=N'ProductTargetLedgerPosting' AND l.CashMoveID IS NULL
    AND ((l.EntryReason=N'product_target' AND l.EntryDirection=N'credit' AND p.Kind=N'credit' AND p.OriginalPostingID IS NULL)
      OR (l.EntryReason=N'product_target_reversal' AND l.EntryDirection=N'debit' AND p.Kind=N'reversal' AND p.OriginalPostingID IS NOT NULL))
  LEFT JOIN dbo.ProductTargetEarning e ON e.TenantID=p.TenantID AND e.BranchID=p.BranchID AND e.InvType=p.InvType AND e.InvID=p.InvID
    AND e.RequestID=p.SourceRequestID AND e.SellerEmpID=p.SellerEmpID AND e.OperatorUserID=p.OperatorUserID AND e.BusinessDate=p.BusinessDate
    AND e.NetMinor=p.NetMinor AND e.EarnedMinor=p.EarnedMinor
  LEFT JOIN dbo.ProductTargetLedgerPosting original ON p.Kind=N'reversal' AND original.PostingID=p.OriginalPostingID AND original.Kind=N'credit'
    AND original.TenantID=p.TenantID AND original.BranchID=p.BranchID AND original.SellerEmpID=p.SellerEmpID
    AND original.InvType=p.InvType AND original.InvID=p.InvID AND original.SourceVersion=p.SourceVersion
    AND original.SourceRequestID=p.SourceRequestID AND original.PayrollMonth=p.PayrollMonth AND original.EarnedMinor=p.EarnedMinor
  LEFT JOIN dbo.ProductTargetEarningReversalProof proof ON proof.ProofID=p.ReversalProofID AND proof.OriginalPostingID=original.PostingID
    AND proof.TenantID=p.TenantID AND proof.BranchID=p.BranchID AND proof.InvType=p.InvType AND proof.InvID=p.InvID
    AND proof.SourceRequestID=p.SourceRequestID AND proof.SourceVersion=p.SourceVersion
    AND proof.ReversalRequestID=p.OperationRequestID AND proof.ReversalBusinessDate=p.PostingDate AND proof.EarnedMinor=p.EarnedMinor
  WHERE l.IsVoided=0 AND l.PayrollMonth=@month AND l.BranchID IN (${branches})
    AND l.EntryReason IN (N'product_target',N'product_target_reversal')
  GROUP BY l.EmpID,l.BranchID;`;
}

export function parseProductTargetLedgerRows(rows: Array<Record<string, unknown>>, branchIds: readonly number[]) {
  const amounts=new Map<string,number>();
  for(const row of rows){
    const emp=Number(row.empId), branch=Number(row.branchId);
    const raw=row.netMinor;
    const cents=typeof raw==='number' ? raw : typeof raw==='string' && /^-?(0|[1-9]\d*)$/.test(raw) ? Number(raw) : NaN;
    const key=emp+':'+branch;
    if(!Number.isSafeInteger(emp)||emp<1||!branchIds.includes(branch)||!Number.isSafeInteger(cents)||
       row.invalidCount!==0||amounts.has(key)) return null;
    amounts.set(key,cents);
  }
  return amounts;
}

export function employeeBalanceWithProductTarget(ordinaryBalance:number,productTargetMinor:number){
  const value=Math.round(ordinaryBalance*100)+productTargetMinor;
  return Number.isSafeInteger(value) ? value/100 : undefined;
}
