import { receiptTraceSqlParams } from './receiptTraceSqlParams';
import { liveCashMovePredicate } from './liveCashMoveSql';
import { verifiedEmployeeTipSql } from '@/lib/accounting/verifiedEmployeeTipsSql';
import { operationalSettlementSql } from './dailyIncomeSql';
import { applyInternalPaymentTransferSql, unverifiedInternalTransferCandidateSql } from './internalPaymentTransferSql';
import { professionalCashInProofSql } from './professionalCashInProofSql';

export const RETROSPECTIVE_RECEIPT_LIMIT = 5000;
export type ReceiptAuditCapabilities = { hasLedger: boolean; hasSettlement: boolean; hasPayrollMirror?: boolean; includeSettlementOrigin?: boolean };

export const PAYROLL_MIRROR_SCHEMA_SQL = `SELECT CASE WHEN
  ${['ID','BranchID','EmpID','WorkDate','DailyWage','Status','CashMoveID','EmployeeIncomeCashMoveID'].map(column =>
    `COL_LENGTH(N'dbo.TblEmpDailyPayroll', N'${column}') IS NOT NULL`).join(' AND ')}
  AND COL_LENGTH(N'dbo.TblCashMove', N'PayrollMonth') IS NOT NULL
  AND COL_LENGTH(N'dbo.TblCashMove', N'IsPayrollDeduction') IS NOT NULL
  THEN 1 ELSE 0 END AS hasPayrollMirror;`;

/** Header provenance is not full ledger/cash proof. Return no source cash, employee or branch ID. */
export const settlementHeaderOriginSql = `
  OUTER APPLY (
    SELECT TOP (1) s.SettlementID AS SettlementHeaderId
    FROM dbo.TblEmpBranchSettlement s
    WHERE s.DestCashMoveID = cm.ID AND s.DestBranchID = @branchId AND s.SourceBranchID <> s.DestBranchID
        AND s.SettlementType = N'cash_transfer' AND s.IsVoided = 0 AND s.ReversalOfSettlementID IS NULL
        AND s.EmpID = cm.EmpID AND cm.invType = N'ايرادات' AND cm.inOut = N'in'
        AND cm.GrandTolal > 0 AND s.Amount = cm.GrandTolal
        AND s.SettlementDate = CONVERT(date, cm.invDate)
        AND EXISTS (SELECT 1 FROM dbo.TblEmp e WHERE e.EmpID = s.EmpID AND e.TenantId = @tenantId)
        AND EXISTS (SELECT 1 FROM dbo.Location loc WHERE loc.LegacyBranchId = s.SourceBranchID AND loc.TenantId = @tenantId)
        AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpBranchSettlement existing WHERE existing.DestCashMoveID = cm.ID)
  ) headerOrigin`;

/** Typed evidence only. Names/notes can participate in existing proofs, but never leave SQL as payload. */
export function retrospectiveReceiptAuditSql(scope: string, options: ReceiptAuditCapabilities, trace = 0) {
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
      ${options.hasSettlement && (trace || options.includeSettlementOrigin) ? 'headerOrigin.SettlementHeaderId,' : ''}
      ${trace ? `registry.OriginCount AS registryCount, registry.OriginId AS registryId,
        registry.OriginKind AS registryKind, ${options.hasLedger ? 'traceLedger.LedgerCount AS ledgerCount, traceLedger.LedgerId AS exactLedgerId, traceLedger.LedgerKind AS exactLedgerKind,' : ''}
        ${options.hasPayrollMirror ? 'payrollProof.PayrollId, payrollProof.PayrollPeerId,' : ''}
        CASE WHEN cat.CatName IN (N'معادلة', N'تبس', N'تمويل من موظف', N'رد سلفة', N'إيراد آخر للمحل', N'تحصيل غير ربحي', N'تحويل بين طرق الدفع')
          THEN cat.CatName ELSE NULL END AS canonicalCategory,` : ''}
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
    ${trace ? `OUTER APPLY (
      SELECT COUNT(*) AS OriginCount, CASE WHEN COUNT(*) = 1 THEN MIN(reg.Id) END AS OriginId,
        CASE WHEN COUNT(*) = 1 THEN MAX(CASE WHEN reg.Kind = N'post' AND reg.SourceRef LIKE N'income:%' THEN N'registered-income'
          WHEN reg.Kind = N'transfer_in' THEN N'registered-transfer' ELSE N'other-registry' END) END AS OriginKind
      FROM dbo.TreasuryMovementRegistry reg WHERE reg.CashMoveId = cm.ID AND reg.TenantId = @tenantId
    ) registry
    ${options.hasLedger ? `OUTER APPLY (
      SELECT COUNT(*) AS LedgerCount, CASE WHEN COUNT(*) = 1 THEN MIN(l.ID) END AS LedgerId,
        CASE WHEN COUNT(*) = 1 THEN MIN(l.EntryReason) END AS LedgerKind
      FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblEmp e ON e.EmpID = l.EmpID AND e.TenantId = @tenantId
      WHERE l.CashMoveID = cm.ID AND l.BranchID = cm.BranchID AND l.EmpID = cm.EmpID AND l.EntryDirection = N'credit'
        AND ISNULL(l.IsVoided,0) = 0 AND l.Amount = cm.GrandTolal AND cm.GrandTolal > 0
        AND l.EntryDate = CONVERT(date, cm.invDate) AND l.RefType = N'TblCashMove' AND l.RefID = cm.ID
        AND l.EntryReason IN (N'tip',N'advance_repayment',N'employee_funding')
    ) traceLedger` : ''}` : ''}
    ${(trace || options.includeSettlementOrigin) && options.hasSettlement ? settlementHeaderOriginSql : ''}
    ${trace && options.hasPayrollMirror ? `OUTER APPLY (
      SELECT TOP (1) payroll.ID AS PayrollId, outCash.ID AS PayrollPeerId
      FROM dbo.TblEmpDailyPayroll payroll
      JOIN dbo.TblEmp emp ON emp.EmpID = payroll.EmpID AND emp.TenantId = @tenantId
      JOIN dbo.TblCashMove outCash ON outCash.ID = payroll.CashMoveID
      WHERE payroll.EmployeeIncomeCashMoveID = cm.ID AND payroll.BranchID = @branchId
        AND payroll.Status = N'PostedToCashMove' AND payroll.EmpID = cm.EmpID
        AND payroll.WorkDate = CONVERT(date, cm.invDate) AND payroll.DailyWage = cm.GrandTolal
        AND cm.IsEmployeePayrollIncome = 1 AND cm.invType = N'ايرادات' AND cm.GrandTolal > 0
        AND cm.PayrollMonth = DATEFROMPARTS(YEAR(payroll.WorkDate), MONTH(payroll.WorkDate), 1)
        AND outCash.ID <> cm.ID AND outCash.BranchID = cm.BranchID AND outCash.EmpID = cm.EmpID
        AND outCash.invType = N'مصروفات' AND outCash.inOut = N'out' AND outCash.IsPayrollDeduction = 1
        AND outCash.GrandTolal = cm.GrandTolal AND CONVERT(date, outCash.invDate) = payroll.WorkDate
        AND outCash.PayrollMonth = cm.PayrollMonth AND ${liveCashMovePredicate('outCash')}
        AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpDailyPayroll pIn WHERE pIn.EmployeeIncomeCashMoveID = cm.ID)
        AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpDailyPayroll pOut WHERE pOut.CashMoveID = outCash.ID)
    ) payrollProof` : ''}
    WHERE ${scope} AND cm.inOut = N'in'
      ${trace ? `AND cm.ID IN (${receiptTraceSqlParams(trace)})` : ''}
    ORDER BY cm.invDate DESC, cm.ID DESC;
  `;
}
