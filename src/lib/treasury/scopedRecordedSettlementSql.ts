import 'server-only';
import { positiveDriverId } from './positiveDriverId';
import type { BeneficiaryViewer, ScopedBeneficiaryReceipt } from './beneficiaryDisclosure';

/**
 * Recorded employee identity, not full cash-pair classification.
 * Only use with authenticated existing audit WHERE and a freshly scoped,
 * exact origin reference. Bind @settlementId as bigint and @sourceBranchId
 * from the actor's same-tenant explicit report grants; never take them from HTTP.
 */
export function scopedRecordedSettlementSql(where: string): string {
  return `
    SELECT TOP (2) s.EmpID AS employeeId, s.SettlementID AS settlementId, s.SourceBranchID AS sourceBranchId,
      outgoing.ID AS sourceLedgerId, incoming.ID AS destLedgerId
    FROM dbo.TblCashMove cm
    LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
    INNER JOIN dbo.TblEmpBranchSettlement s ON s.DestCashMoveID = cm.ID AND s.SettlementID = @settlementId
      AND s.DestBranchID = @branchId AND s.SourceBranchID = @sourceBranchId AND s.EmpID = cm.EmpID
    INNER JOIN dbo.TblEmp emp ON emp.EmpID = s.EmpID AND emp.TenantId = @tenantId
    INNER JOIN dbo.TblEmpLedgerEntry incoming ON incoming.RefType IN(N'EmpBranchSettlement',N'EmpBranchSettlement:dest')
      AND incoming.RefID = s.SettlementID AND incoming.EntryReason = N'settlement'
      AND incoming.IsVoided = 0 AND incoming.EntryDirection = N'credit'
      AND incoming.BranchID = s.DestBranchID AND incoming.EmpID = s.EmpID
      AND incoming.EntryDate = s.SettlementDate AND incoming.Amount = s.Amount
      AND (s.DestLedgerEntryID IS NULL OR incoming.ID = s.DestLedgerEntryID)
      AND (incoming.CashMoveID IS NULL OR incoming.CashMoveID = cm.ID)
    INNER JOIN dbo.TblEmpLedgerEntry outgoing ON outgoing.RefType IN(N'EmpBranchSettlement',N'EmpBranchSettlement:source')
      AND outgoing.RefID = s.SettlementID AND outgoing.EntryReason = N'settlement'
      AND outgoing.IsVoided = 0 AND outgoing.EntryDirection = N'debit'
      AND outgoing.BranchID = s.SourceBranchID AND outgoing.EmpID = s.EmpID
      AND outgoing.EntryDate = s.SettlementDate AND outgoing.Amount = s.Amount
      AND (s.SourceLedgerEntryID IS NULL OR outgoing.ID = s.SourceLedgerEntryID)
      AND (s.SourceCashMoveID IS NULL OR outgoing.CashMoveID IS NULL OR s.SourceCashMoveID = outgoing.CashMoveID)
    WHERE (${where}) AND cm.ID = @receiptId AND cm.BranchID = @branchId
      AND cm.inOut = N'in' AND cm.invType = N'ايرادات' AND cm.GrandTolal > 0
      AND ISNULL(cm.IsReversed, 0) = 0 AND cm.ReversalOfCashMoveId IS NULL
      AND cm.GrandTolal = CONVERT(decimal(28,2), @receiptCents) / 100
      AND s.Amount = cm.GrandTolal AND s.SettlementDate = CONVERT(date, cm.invDate)
      AND s.SettlementType = N'cash_transfer' AND s.IsVoided = 0 AND s.ReversalOfSettlementID IS NULL
      AND s.SourceBranchID <> s.DestBranchID AND outgoing.ID <> incoming.ID
      AND ((incoming.RefType=N'EmpBranchSettlement' AND outgoing.RefType=N'EmpBranchSettlement')
        OR (incoming.RefType=N'EmpBranchSettlement:dest' AND outgoing.RefType=N'EmpBranchSettlement:source'
          AND incoming.ID=s.DestLedgerEntryID AND outgoing.ID=s.SourceLedgerEntryID
          AND incoming.CashMoveID=s.DestCashMoveID AND outgoing.CashMoveID=s.SourceCashMoveID
          AND 1=(SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry sourceLink WHERE sourceLink.CashMoveID=s.SourceCashMoveID AND ISNULL(sourceLink.IsVoided,0)=0)
          AND 1=(SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry destLink WHERE destLink.CashMoveID=s.DestCashMoveID AND ISNULL(destLink.IsVoided,0)=0)
          AND EXISTS(SELECT 1 FROM dbo.TblExpINCat incomingCat WHERE incomingCat.ExpINID=cm.ExpINID AND incomingCat.TenantId=@tenantId AND incomingCat.ExpINType=N'ايرادات')
          AND EXISTS(SELECT 1 FROM dbo.TblCashMove typedSource JOIN dbo.TblExpINCat sourceCat ON sourceCat.ExpINID=typedSource.ExpINID
             AND sourceCat.TenantId=@tenantId AND sourceCat.ExpINType=N'مصروفات'
             JOIN dbo.TblPaymentMethods method ON method.PaymentID=typedSource.PaymentMethodID AND method.TenantId=@tenantId
             WHERE typedSource.ID=s.SourceCashMoveID AND typedSource.PaymentMethodID=cm.PaymentMethodID)))
      AND EXISTS (SELECT 1 FROM dbo.Location loc WHERE loc.LegacyBranchId = cm.BranchID AND loc.TenantId = @tenantId)
      AND EXISTS (SELECT 1 FROM dbo.Location loc WHERE loc.LegacyBranchId = s.SourceBranchID AND loc.TenantId = @tenantId)
      AND NOT EXISTS (SELECT 1 FROM dbo.TblEmpBranchSettlement r WHERE r.ReversalOfSettlementID = s.SettlementID AND r.IsVoided = 0)
      AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpBranchSettlement h WHERE h.DestCashMoveID = cm.ID)
      AND 2 = (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry e WHERE e.RefType IN(N'EmpBranchSettlement',N'EmpBranchSettlement:source',N'EmpBranchSettlement:dest')
        AND e.RefID = s.SettlementID AND e.EntryReason = N'settlement' AND e.IsVoided = 0)
      AND (COALESCE(s.SourceCashMoveID, outgoing.CashMoveID) IS NULL OR EXISTS (
        SELECT 1 FROM dbo.TblCashMove src WHERE src.ID = COALESCE(s.SourceCashMoveID, outgoing.CashMoveID)
          AND src.ID <> cm.ID AND src.BranchID = s.SourceBranchID AND src.EmpID = s.EmpID
          AND src.inOut = N'out' AND src.invType = N'مصروفات' AND src.GrandTolal = s.Amount
          AND CONVERT(date, src.invDate) = s.SettlementDate
          AND ISNULL(src.IsReversed, 0) = 0 AND src.ReversalOfCashMoveId IS NULL
      ));`;
}

type Origin = { settlementId: number; sourceBranchId: number };
type Proof = Omit<Origin, 'settlementId'> & { settlementId: number | string; employeeId: number; sourceLedgerId: number; destLedgerId: number };
type ReadEmployee = (selected: { tenantId: string; employeeId: number }) => Promise<
  { tenantId: string; employeeId: number; displayName: string } | null>;
const id = (n: number) => Number.isSafeInteger(n) && n > 0;
const label = (s?: string) => s?.trim() && s.trim().length <= 160 && !/[\p{Cc}\p{Cf}]/u.test(s.trim()) ? s.trim() : null;

export async function readRecordedSettlementBeneficiary(
  viewer: BeneficiaryViewer,
  receipt: ScopedBeneficiaryReceipt,
  origin: Origin,
  branchTitles: ReadonlyMap<number, string>,
  readProof: (receipt: ScopedBeneficiaryReceipt, origin: Origin) => Promise<readonly Proof[]>,
  readEmployee: ReadEmployee,
) {
  if (viewer.hrPageAllowed !== true || viewer.treasuryEvidenceAllowed !== true || viewer.treasuryReportAllowed !== true
    || !viewer.tenantId || receipt.tenantId !== viewer.tenantId || receipt.branchId !== viewer.activeBranchId
    || receipt.branchId !== viewer.expectedBranchId || origin.sourceBranchId === receipt.branchId
    || !viewer.reportGrantBranchIds.includes(receipt.branchId) || !viewer.reportGrantBranchIds.includes(origin.sourceBranchId)
    || ![receipt.branchId, receipt.receiptId, receipt.amountCents, origin.settlementId, origin.sourceBranchId].every(id)) return null;
  const from = label(branchTitles.get(origin.sourceBranchId)), to = label(branchTitles.get(receipt.branchId));
  if (!from || !to) return null;
  try {
    const rows = await readProof(receipt, origin);
    const row = rows[0];
    if (rows.length !== 1 || !row || positiveDriverId(row.settlementId) !== origin.settlementId || row.sourceBranchId !== origin.sourceBranchId
        || ![row.employeeId, row.sourceLedgerId, row.destLedgerId].every(id) || row.sourceLedgerId === row.destLedgerId) return null;
    const employee = await readEmployee({ tenantId: receipt.tenantId, employeeId: row.employeeId });
    if (!employee || employee.tenantId !== receipt.tenantId || employee.employeeId !== row.employeeId) return null;
    const displayName = label(employee.displayName);
    return displayName ? { role: 'beneficiary' as const, displayName, from, to,
      evidenceScope: 'recorded-settlement-beneficiary' as const,
      label: 'المستفيد المسجّل في قيد التسوية',
      financialClassification: 'under-review' as const } : null;
  } catch {
    return null;
  }
}
