import { verifiedEmployeeTipSql } from '@/lib/accounting/verifiedEmployeeTipsSql';
import { operationalSettlementSql } from './dailyIncomeSql';
import { applyInternalPaymentTransferSql, unverifiedInternalTransferCandidateSql } from './internalPaymentTransferSql';
import { professionalCashInProofSql } from './professionalCashInProofSql';

export const RETROSPECTIVE_RECEIPT_LIMIT = 5000;
export type ReceiptAuditCapabilities = { hasLedger: boolean; hasSettlement: boolean };

/** Typed evidence only. Names/notes can participate in existing proofs, but never leave SQL as payload. */
export function retrospectiveReceiptAuditSql(scope: string, options: ReceiptAuditCapabilities) {
  const tip = options.hasLedger ? verifiedEmployeeTipSql('cm', 'cat') : '1 = 0';
  const proof = professionalCashInProofSql({ ...options, verifiedTipSql: tip });
  return `
    SELECT TOP (${RETROSPECTIVE_RECEIPT_LIMIT + 1})
      cm.ID AS id, CONVERT(char(10), cm.invDate, 23) AS receiptDate, CONVERT(char(10), COALESCE(workDay.NewDay, CASE WHEN cm.BusinessDayID IS NULL THEN sm.NewDay END), 23) AS businessDate,
      cat.ExpINID AS categoryId, CASE WHEN cat.ExpINID IS NULL THEN 0 ELSE 1 END AS scopedCategory,
      payment.PaymentID AS methodId, cm.GrandTolal AS amount, cm.invType AS recordedInvoiceType,
      CASE WHEN cat.CatName = N'معادلة' THEN 1 ELSE 0 END AS deductionOffsetCandidate,
      CASE WHEN cm.EmpID > 0 OR cat.CatName IN (N'تبس', N'تمويل من موظف', N'رد سلفة') THEN 1 ELSE 0 END AS employeeReceiptCandidate,
      ISNULL(cm.IsEmployeePayrollIncome, 0) AS legacyPayrollMirror,
      CASE WHEN employeeMap.TxnKind = N'revenue' THEN 1 ELSE 0 END AS mappedEmployeeReceipt,
      ${operationalSettlementSql()} AS possibleOperationalSettlement,
      CASE WHEN ${unverifiedInternalTransferCandidateSql()} THEN 1 ELSE 0 END AS possiblePaymentTransfer,
      verified.kind AS proofKind, internalTransfer.PeerCashMoveId AS transferPeerId,
      ${options.hasLedger ? 'ledgerProof.LedgerId' : 'NULL'} AS ledgerId,
      ${options.hasLedger && options.hasSettlement ? 'settlementProof.SettlementId' : 'NULL'} AS settlementId,
      COUNT(*) OVER () AS scopeCount,
      SUM(CONVERT(decimal(28,2), cm.GrandTolal)) OVER () AS scopeTotal,
      CONVERT(varchar(33), SYSUTCDATETIME(), 126) + 'Z' AS snapshotTime
    FROM dbo.TblCashMove cm
    LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
    LEFT JOIN dbo.TblNewDay workDay ON workDay.ID = cm.BusinessDayID AND workDay.BranchID = @branchId
    LEFT JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID AND cat.TenantId = @tenantId
    LEFT JOIN dbo.TblPaymentMethods payment ON payment.PaymentID = cm.PaymentMethodID AND payment.TenantId = @tenantId
    OUTER APPLY (
      SELECT TOP (1) mapping.TxnKind
      FROM dbo.TblExpCatEmpMap mapping
      INNER JOIN dbo.TblEmp employee ON employee.EmpID = mapping.EmpID AND employee.TenantId = @tenantId
      WHERE mapping.ExpINID = cat.ExpINID AND mapping.IsActive = 1 ORDER BY mapping.ID DESC
    ) employeeMap
    ${applyInternalPaymentTransferSql()}
    CROSS APPLY (SELECT ${proof} AS kind) verified
    ${options.hasLedger ? `OUTER APPLY (
      SELECT MIN(ledger.ID) AS LedgerId
      FROM dbo.TblEmpLedgerEntry ledger
      WHERE ledger.CashMoveID = cm.ID AND ledger.EntryDirection = N'credit' AND ISNULL(ledger.IsVoided, 0) = 0
        AND ((verified.kind = N'employee-tips' AND ledger.EntryReason = N'tip')
          OR (verified.kind = N'employee-funding' AND ledger.EntryReason = N'employee_funding'))
    ) ledgerProof` : ''}
    ${options.hasLedger && options.hasSettlement ? `OUTER APPLY (
      SELECT MIN(settlement.SettlementID) AS SettlementId
      FROM dbo.TblEmpBranchSettlement settlement
      WHERE verified.kind = N'employee-cash-settlements' AND settlement.DestCashMoveID = cm.ID
        AND settlement.DestBranchID = @branchId
    ) settlementProof` : ''}
    WHERE ${scope} AND cm.inOut = N'in'
    ORDER BY cm.invDate DESC, cm.ID DESC;
  `;
}
