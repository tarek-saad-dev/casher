import { liveCashMovePredicate } from './liveCashMoveSql';

/** Review evidence only: matching dimensions never turn an old offset into a proven relationship. */
export function deductionOffsetReviewSql(scope: string, exactCandidates = false): string {
  return `
    WITH ${exactCandidates ? 'ExactTraceIds AS (SELECT TRY_CONVERT(int, value) AS id FROM STRING_SPLIT(@traceIds, N\',\')), ' : ''}LegacyDeductionReceipts AS (
      SELECT cm.ID, cm.BranchID, cm.invDate, cm.invTime, cm.BusinessDayID, cm.ShiftMoveID, cm.PaymentMethodID, cm.GrandTolal
      FROM dbo.TblCashMove cm
      LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
      INNER JOIN dbo.TblExpINCat category ON category.ExpINID = cm.ExpINID AND category.TenantId = @tenantId
      WHERE ${scope} AND cm.inOut = N'in' AND cm.invType = N'ايرادات'
        AND category.CatName = N'معادلة' AND category.ExpINType = N'ايرادات' AND ${liveCashMovePredicate('cm')}
    ), CandidatePairs AS (
      SELECT incoming.ID AS incomingId, outgoing.ID AS outgoingId
      FROM LegacyDeductionReceipts incoming
      INNER JOIN dbo.TblCashMove outgoing
        ON outgoing.ID < incoming.ID AND outgoing.BranchID = incoming.BranchID
        AND outgoing.invDate = incoming.invDate AND outgoing.invTime = incoming.invTime
        AND outgoing.BusinessDayID = incoming.BusinessDayID AND outgoing.ShiftMoveID = incoming.ShiftMoveID
        AND outgoing.PaymentMethodID = incoming.PaymentMethodID
        AND outgoing.GrandTolal = incoming.GrandTolal AND incoming.GrandTolal > 0
      WHERE outgoing.invType = N'مصروفات' AND outgoing.inOut = N'out' AND ${liveCashMovePredicate('outgoing')}
        AND EXISTS (
          SELECT 1 FROM dbo.TblExpINCat expenseCategory
          INNER JOIN dbo.TblExpCatEmpMap mapping ON mapping.ExpINID = expenseCategory.ExpINID
          INNER JOIN dbo.TblEmp employee ON employee.EmpID = mapping.EmpID AND employee.TenantId = @tenantId
          INNER JOIN dbo.TblEmpLedgerEntry ledger ON ledger.EmpID = employee.EmpID AND ledger.CashMoveID = outgoing.ID
          WHERE expenseCategory.ExpINID = outgoing.ExpINID AND expenseCategory.TenantId = @tenantId
            AND expenseCategory.ExpINType = N'مصروفات' AND mapping.IsActive = 1 AND mapping.TxnKind = N'advance'
            AND ledger.BranchID = outgoing.BranchID AND ledger.EntryDate = CONVERT(date, outgoing.invDate)
            AND ledger.EntryReason = N'advance' AND ledger.EntryDirection = N'debit' AND ISNULL(ledger.IsVoided,0) = 0
            AND ledger.RefType = N'TblCashMove' AND ledger.RefID = outgoing.ID AND ledger.Amount = outgoing.GrandTolal
        )
    ), Counts AS (
      SELECT incomingId, COUNT(*) AS candidateCount FROM CandidatePairs GROUP BY incomingId
    ), ReciprocalCandidates AS (
      SELECT pairs.incomingId, pairs.outgoingId FROM CandidatePairs pairs
      INNER JOIN Counts countIncoming ON countIncoming.incomingId = pairs.incomingId AND countIncoming.candidateCount = 1
      WHERE NOT EXISTS (SELECT 1 FROM CandidatePairs other WHERE other.outgoingId = pairs.outgoingId AND other.incomingId <> pairs.incomingId)
    )
    ${exactCandidates ? `SELECT incoming.ID AS movementId, COALESCE(counts.candidateCount, 0) AS candidateCount,
      excl.outgoingId AS reciprocalCandidateId
      FROM LegacyDeductionReceipts incoming
      LEFT JOIN Counts counts ON counts.incomingId = incoming.ID
      LEFT JOIN ReciprocalCandidates excl ON excl.incomingId = incoming.ID
      WHERE incoming.ID IN (SELECT id FROM ExactTraceIds);` : `SELECT COUNT(*) AS reviewCount, COALESCE(SUM(incoming.GrandTolal), 0) AS reviewAmount,
      COUNT(excl.incomingId) AS uniqueCandidateCount,
      COUNT(counts.incomingId) - COUNT(excl.incomingId) AS ambiguousCount,
      COUNT(*) - COUNT(counts.incomingId) AS withoutCandidateCount
    FROM LegacyDeductionReceipts incoming
    LEFT JOIN Counts counts ON counts.incomingId = incoming.ID
    LEFT JOIN ReciprocalCandidates excl ON excl.incomingId = incoming.ID;`}
  `;
}
