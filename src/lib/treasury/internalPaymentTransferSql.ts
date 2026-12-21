import { liveCashMovePredicate } from './liveCashMoveSql';

export const INTERNAL_PAYMENT_TRANSFER_CATEGORY = 'تحويل بين طرق الدفع';
export const INTERNAL_PAYMENT_TRANSFER_START_DATE = '2026-12-01';
export const INTERNAL_PAYMENT_TRANSFER_START = INTERNAL_PAYMENT_TRANSFER_START_DATE.replace(/-/g, '');

/** Confirm both live legs and the only two registry rows, never category/name heuristics. */
function provenPairSql() {
  return `
    FROM dbo.TreasuryMovementRegistry transferReg
    JOIN dbo.TreasuryMovementRegistry peerReg
      ON peerReg.TenantId = transferReg.TenantId
      AND peerReg.TransferGroupKey = transferReg.TransferGroupKey
      AND peerReg.Id <> transferReg.Id
    JOIN dbo.TblCashMove transferPeer ON transferPeer.ID = peerReg.CashMoveId
    WHERE transferReg.CashMoveId = cm.ID
      AND cm.invDate >= CONVERT(date, '${INTERNAL_PAYMENT_TRANSFER_START}', 112)
      AND transferReg.TransferGroupKey LIKE CONCAT(N'treasury.transfer:', cm.BranchID, N':_%')
      AND transferReg.SourceRef = transferReg.TransferGroupKey
      AND peerReg.SourceRef = transferReg.TransferGroupKey
      AND EXISTS (SELECT 1 FROM dbo.Location loc
                  WHERE loc.LegacyBranchId = cm.BranchID AND loc.TenantId = transferReg.TenantId)
      AND NOT EXISTS (
        SELECT 1 FROM dbo.TreasuryMovementRegistry extra
        WHERE extra.TenantId = transferReg.TenantId
          AND extra.TransferGroupKey = transferReg.TransferGroupKey
          AND extra.Id <> transferReg.Id AND extra.Id <> peerReg.Id
      )
      AND NOT EXISTS (
        SELECT 1 FROM dbo.TreasuryMovementRegistry linked
        WHERE linked.CashMoveId IN (cm.ID, transferPeer.ID)
          AND linked.Id <> transferReg.Id AND linked.Id <> peerReg.Id
      )
      AND transferPeer.ID <> cm.ID
      AND transferPeer.BranchID = cm.BranchID AND transferPeer.invDate = cm.invDate
      AND (transferPeer.BusinessDayID = cm.BusinessDayID OR (transferPeer.BusinessDayID IS NULL AND cm.BusinessDayID IS NULL))
      AND (transferPeer.ShiftMoveID = cm.ShiftMoveID OR (transferPeer.ShiftMoveID IS NULL AND cm.ShiftMoveID IS NULL))
      AND transferPeer.PaymentMethodID <> cm.PaymentMethodID
      AND transferPeer.GrandTolal = cm.GrandTolal AND cm.GrandTolal > 0
      AND ${liveCashMovePredicate('cm')} AND ${liveCashMovePredicate('transferPeer')}
      AND (
        (cm.inOut = N'out' AND cm.invType = N'مصروفات' AND transferReg.Kind = N'transfer_out'
          AND transferPeer.inOut = N'in' AND transferPeer.invType = N'ايرادات' AND peerReg.Kind = N'transfer_in'
          AND transferReg.IdempotencyKey = CONCAT(transferReg.TransferGroupKey, N':out')
          AND peerReg.IdempotencyKey = CONCAT(transferReg.TransferGroupKey, N':in'))
        OR
        (cm.inOut = N'in' AND cm.invType = N'ايرادات' AND transferReg.Kind = N'transfer_in'
          AND transferPeer.inOut = N'out' AND transferPeer.invType = N'مصروفات' AND peerReg.Kind = N'transfer_out'
          AND transferReg.IdempotencyKey = CONCAT(transferReg.TransferGroupKey, N':in')
          AND peerReg.IdempotencyKey = CONCAT(transferReg.TransferGroupKey, N':out'))
      )`;
}

/** Never use this proof to remove either leg from cash or reconciliation totals. */
export function isInternalPaymentTransferSql(): string {
  return `EXISTS (SELECT 1 ${provenPairSql()})`;
}

export function applyInternalPaymentTransferSql(): string {
  return `OUTER APPLY (
    SELECT TOP (1) transferPeer.ID AS PeerCashMoveId, transferPeer.PaymentMethodID AS PeerPaymentMethodId,
      transferReg.TenantId AS PairTenantId
    ${provenPairSql()}
  ) internalTransfer`;
}

/** Display cue only. An exact label or incomplete register does not prove pairing. */
export function unverifiedInternalTransferCandidateSql(): string {
  return `(cm.invDate >= CONVERT(date, '${INTERNAL_PAYMENT_TRANSFER_START}', 112)
    AND (
      EXISTS (
        SELECT 1 FROM dbo.TreasuryMovementRegistry candidate
        JOIN dbo.Location loc ON loc.TenantId = candidate.TenantId AND loc.LegacyBranchId = cm.BranchID
        WHERE candidate.CashMoveId = cm.ID AND candidate.Kind IN (N'transfer_out', N'transfer_in')
          AND candidate.TransferGroupKey LIKE CONCAT(N'treasury.transfer:', cm.BranchID, N':_%')
      )
      OR EXISTS (
        SELECT 1 FROM dbo.TblExpINCat c
        JOIN dbo.Location loc ON loc.TenantId = c.TenantId AND loc.LegacyBranchId = cm.BranchID
        WHERE c.ExpINID = cm.ExpINID AND c.ExpINType = cm.invType
          AND c.CatName = N'${INTERNAL_PAYMENT_TRANSFER_CATEGORY}'
      )
    ))`;
}
