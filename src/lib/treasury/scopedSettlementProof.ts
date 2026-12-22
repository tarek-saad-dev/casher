import 'server-only';
import { readTreasuryBeneficiary, type BeneficiaryViewer, type ScopedBeneficiaryReceipt } from './beneficiaryDisclosure';
import { employeeCashSettlement } from './professionalCashInProofSql';

/** Bind sourceBranchId from a valid report grant, not from an untrusted request.
 * Scope comes from the existing authenticated receipt-audit filters.
 * Caller must verify both reversal columns, settlement and ledger capabilities.
 */
export function scopedSettlementProofSql(where: string): string {
  return `
    SELECT TOP (2) cm.EmpID AS employeeId, s.SettlementID AS settlementId,
      s.SourceBranchID AS sourceBranchId, s.SourceCashMoveID AS sourceCashId,
      s.SourceLedgerEntryID AS sourceLedgerId, s.DestLedgerEntryID AS destLedgerId
    FROM dbo.TblCashMove cm
    LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
    INNER JOIN dbo.TblEmpBranchSettlement s ON s.DestCashMoveID = cm.ID
      AND s.SourceBranchID = @sourceBranchId AND s.DestBranchID = @branchId
    INNER JOIN dbo.TblCashMove liveSource ON liveSource.ID = s.SourceCashMoveID
      AND liveSource.BranchID = @sourceBranchId
      AND ISNULL(liveSource.IsReversed, 0) = 0 AND liveSource.ReversalOfCashMoveId IS NULL
    WHERE (${where}) AND cm.ID = @receiptId AND cm.BranchID = @branchId
      AND cm.invType = N'ايرادات' AND cm.inOut = N'in' AND cm.GrandTolal > 0
      AND ISNULL(cm.IsReversed, 0) = 0 AND cm.ReversalOfCashMoveId IS NULL
      AND cm.GrandTolal = CONVERT(decimal(28, 2), @receiptCents) / 100
      AND EXISTS (SELECT 1 FROM dbo.Location loc WHERE loc.LegacyBranchId = cm.BranchID AND loc.TenantId = @tenantId)
      AND (${employeeCashSettlement});`;
}

type ProofRow = {
  employeeId: number; sourceBranchId: number; settlementId: number;
  sourceCashId: number; sourceLedgerId: number; destLedgerId: number;
};

/** Display titles must come from the same current authorized branch grants.
 * Absence, origin-only evidence and unauthorized source all return null.
 */
export async function readScopedSettlementBeneficiary(
  viewer: BeneficiaryViewer,
  receipt: ScopedBeneficiaryReceipt,
  sourceBranchId: number,
  branchTitles: ReadonlyMap<number, string>,
  readProof: (receipt: ScopedBeneficiaryReceipt, sourceBranchId: number) => Promise<readonly ProofRow[]>,
  readEmployee: Parameters<typeof readTreasuryBeneficiary>[3],
) {
  if (viewer.hrPageAllowed !== true || viewer.treasuryEvidenceAllowed !== true || viewer.treasuryReportAllowed !== true
    || !viewer.tenantId || viewer.tenantId !== receipt.tenantId
    || viewer.activeBranchId !== receipt.branchId || viewer.expectedBranchId !== receipt.branchId
    || sourceBranchId === receipt.branchId || !viewer.reportGrantBranchIds.includes(sourceBranchId)
    || !viewer.reportGrantBranchIds.includes(receipt.branchId)
    || ![sourceBranchId, receipt.branchId, receipt.receiptId, receipt.amountCents].every(value => Number.isSafeInteger(value) && value > 0)) return null;
  const from = branchTitles.get(sourceBranchId)?.trim(), to = branchTitles.get(receipt.branchId)?.trim();
  if (!from || !to || [from, to].some(title => title.length > 160 || /[\p{Cc}\p{Cf}]/u.test(title))) return null;
  try {
    const rows = await readProof(receipt, sourceBranchId);
    if (rows.length !== 1 || rows[0]?.sourceBranchId !== sourceBranchId) return null;
    const result = await readTreasuryBeneficiary(viewer, receipt, rows.map(row => ({
      ...row, kind: 'employee-cash-settlement', scope: receipt,
    })), readEmployee);
    return result ? { role: 'beneficiary' as const, displayName: result.displayName, from, to } : null;
  } catch {
    return null;
  }
}
