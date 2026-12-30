import { roundMoney } from '@/lib/reportMonthUtils';

export type PartnerEntitlementEvidence = { deductions: number; ambiguousDeductions?: boolean; verifiedPeriodWithdrawals: number | null };
export type PartnerEmployeeEntitlement =
  | { net: number | null; basis: 'controlled' }
  | { gross: number; deductions: number | null; net: number | null; basis: 'ledger'; verifiedPeriodWithdrawals: number | null };

/** A separate display projection only; never a P&L or cash-balance formula. */
export function projectPartnerEntitlement(args: {
  gross: number; evidence: PartnerEntitlementEvidence;
  basis: PartnerEmployeeEntitlement['basis'];
}): PartnerEmployeeEntitlement {
  const gross = roundMoney(args.gross);
  const deductions = roundMoney(args.evidence.deductions);
  const net = args.evidence.ambiguousDeductions ? null : roundMoney(gross - deductions);
  return args.basis === 'controlled' ? { net, basis: 'controlled' } : {
    gross, deductions: args.evidence.ambiguousDeductions ? null : deductions, net, basis: 'ledger', verifiedPeriodWithdrawals: args.evidence.verifiedPeriodWithdrawals,
  };
}

/** Exact ledger reason, not generic adjustments. Explicit payroll month wins over posting date. */
export const partnerDeductionEvidenceSql = `
  SELECT l.EmpID, SUM(CASE WHEN link.peerCount <= 1 THEN l.Amount ELSE 0 END) AS amount,
    MAX(CASE WHEN link.peerCount > 1 THEN 1 ELSE 0 END) AS ambiguous
  FROM dbo.TblEmpLedgerEntry l
  INNER JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenantId
  OUTER APPLY (SELECT COUNT_BIG(*) AS peerCount FROM dbo.TblEmpLedgerEntry other
    WHERE other.CashMoveID=l.CashMoveID AND other.IsVoided=0) link
  WHERE l.BranchID=@branchId AND l.IsVoided=0 AND l.EntryDirection=N'debit'
    AND l.EntryReason=N'deduction'
    AND (l.PayrollMonth=@payrollMonth OR (l.PayrollMonth IS NULL
      AND l.EntryDate>=@start AND l.EntryDate<DATEADD(day,1,@end)))
    AND EXISTS (SELECT 1 FROM dbo.Location b WHERE b.LegacyBranchId=@branchId AND b.TenantId=@tenantId)
  GROUP BY l.EmpID
`;

/** Prove unique, live, same-amount cash outflow; period is actual cash date, not payroll month.
 * Count only exact one-to-one ledger links; ambiguous duplicate links fail closed.
 * Excludes deduction mirrors, settlement and funding by exact entry reason.
 */
export const partnerWithdrawalEvidenceSql = `
  SELECT l.EmpID, SUM(cm.GrandTolal) AS amount
  FROM dbo.TblEmpLedgerEntry l
  INNER JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenantId
  INNER JOIN dbo.TblCashMove cm ON cm.ID=l.CashMoveID AND cm.BranchID=l.BranchID
  WHERE l.BranchID=@branchId AND l.IsVoided=0 AND l.EntryDirection=N'debit'
    AND l.EntryReason IN (N'advance',N'payout') AND l.Amount>0
    AND cm.invType=N'مصروفات' AND cm.inOut=N'out'
    AND cm.GrandTolal=l.Amount AND ISNULL(cm.IsReversed,0)=0 AND cm.ReversalOfCashMoveId IS NULL
    AND cm.invDate>=@start AND cm.invDate<DATEADD(day,1,@end)
    AND NOT EXISTS (SELECT 1 FROM dbo.TblEmpLedgerEntry other
      WHERE other.CashMoveID=l.CashMoveID AND other.ID<>l.ID AND other.IsVoided=0)
    AND EXISTS (SELECT 1 FROM dbo.Location b WHERE b.LegacyBranchId=@branchId AND b.TenantId=@tenantId)
  GROUP BY l.EmpID
`;

/** CUT's historical report display used salary plus target before Dec 2026.
 * Scope the exception to the two existing legacy branch identities. Never
 * change the underlying entitlement evidence, payroll, treasury or P&L.
 */
export function useHistoricalPartnerSalaryDisplay(input: {year:number; month:number; branchId:number; branchCode:string}): boolean {
  const {year,month,branchId,branchCode}=input;
  return Number.isInteger(year) && Number.isInteger(month) && month>=1 && month<=12
    && (year<2026 || (year===2026 && month<12))
    && ((branchId===1 && branchCode==='GLEEM') || (branchId===3 && branchCode==='CAMP_CAESAR'));
}

export function historicalPartnerSalaryDisplay(row: {salaryAndTarget:number}, enabled:boolean): {historicalSalaryAndTarget?:number} {
  return enabled ? {historicalSalaryAndTarget:row.salaryAndTarget} : {};
}
