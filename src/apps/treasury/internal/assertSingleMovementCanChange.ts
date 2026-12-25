import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { assertProductPayoutCashCanMutate } from '@/lib/services/productPayoutCashMutationGuard';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';

/** Same command guard for even generic cash/ledger deletion paths. */
export const EMPLOYEE_SETTLEMENT_SINGLE_LEG_GUARD_SQL = `IF OBJECT_ID(N'dbo.TblEmpBranchSettlement',N'U') IS NOT NULL
  EXEC sys.sp_executesql N'IF EXISTS(
    SELECT 1 FROM dbo.TblEmpBranchSettlement WITH (UPDLOCK,HOLDLOCK)
    WHERE SourceCashMoveID=@id OR DestCashMoveID=@id)
    THROW 51007,N''لا يمكن تعديل أو حذف طرف من تسوية موظف بين الفروع'',1;',
    N'@id int',@id=@cashMoveId;`;

/** Typed repayment and its linked reversal must use the dedicated audited command.
 * Do not require a currently active ledger entry: historical voided rows are evidence too.
 * Optional legacy schema is probed before any dynamic reference.
 */
export const EMPLOYEE_REPAYMENT_SINGLE_LEG_GUARD_SQL = `IF OBJECT_ID(N'dbo.TblEmpLedgerEntry',N'U') IS NOT NULL
  BEGIN
    EXEC sys.sp_executesql N'IF EXISTS(
      SELECT 1 FROM dbo.TblEmpLedgerEntry WITH (UPDLOCK,HOLDLOCK)
      WHERE EntryReason=N''advance_repayment'' AND
        (CashMoveID=@id OR (RefType=N''TblCashMove'' AND RefID=@id)))
      THROW 51008,N''لا يمكن تعديل أو حذف حركة رد سلفة مرتبطة بالدفتر'',1;',
      N'@id int',@id=@cashMoveId;
    IF COL_LENGTH(N'dbo.TblCashMove',N'ReversalOfCashMoveId') IS NOT NULL
      EXEC sys.sp_executesql N'IF EXISTS(
        SELECT 1 FROM dbo.TblCashMove r WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.TblEmpLedgerEntry l WITH(UPDLOCK,HOLDLOCK)
          ON l.CashMoveID=r.ReversalOfCashMoveId
          OR (l.RefType=N''TblCashMove'' AND l.RefID=r.ReversalOfCashMoveId)
        WHERE r.ID=@id AND l.EntryReason=N''advance_repayment'')
        THROW 51008,N''لا يمكن تعديل أو حذف طرف من عكس رد السلفة'',1;',
        N'@id int',@id=@cashMoveId;
  END;`;

export const LINKED_TRANSFER_CHANGE_ERROR =
  'لا يمكن تعديل أو حذف أو عكس طرف واحد من تحويل طرق الدفع؛ لازم الطرفين يفضلوا مرتبطين.';

export class LinkedPaymentTransferChangeError extends Error {
  readonly statusCode = 409;
  constructor() {
    super(LINKED_TRANSFER_CHANGE_ERROR);
    this.name = 'LinkedPaymentTransferChangeError';
  }
}

export const DEDUCTION_CHANGE_ERROR =
  'هذه الحركة مرتبطة بخصم أو معادلة خصم؛ لا يمكن تعديل أو حذف طرف واحد قبل مراجعة القيود المرتبطة.';

export class DeductionSingleMovementChangeError extends Error {
  readonly statusCode = 409;
  constructor() {
    super(DEDUCTION_CHANGE_ERROR);
    this.name = 'DeductionSingleMovementChangeError';
  }
}

/**
 * Acquire update and key-range locks on the cash-move registry lookup in the
 * same transaction as the mutation. Guard every recorded transfer leg,
 * including incomplete evidence: missing peer evidence must never authorize
 * a single-leg mutation. Reporting eligibility remains a separate rule.
 */
export async function assertSingleMovementCanChange(
  tx: Transaction,
  cashMoveId: number,
): Promise<void> {
  const found = await new sql.Request(tx)
    .input('cashMoveId', sql.Int, cashMoveId)
    .query<{ LinkedTransfer: number; ProtectedDeduction: number }>(`
      DECLARE @linkedTransfer int = 0, @protectedDeduction int = 0;
      SELECT TOP (1) @linkedTransfer = 1
      FROM dbo.TreasuryMovementRegistry WITH (UPDLOCK, HOLDLOCK)
      WHERE CashMoveId = @cashMoveId
        AND Kind IN (N'transfer_in', N'transfer_out')
        AND TransferGroupKey LIKE N'treasury.transfer:%';
      IF @linkedTransfer = 0
      BEGIN
        -- Canonical offset protected even when the historical peer is missing.
        -- A legacy candidate only blocks mutation; it is NEVER proof of linkage.
        IF EXISTS (
          SELECT 1
          FROM dbo.TblCashMove cm WITH (UPDLOCK, HOLDLOCK)
          INNER JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID
          WHERE cm.ID = @cashMoveId AND ${liveCashMovePredicate('cm')}
            AND EXISTS (
              SELECT 1 FROM dbo.Location loc
              WHERE loc.LegacyBranchId = cm.BranchID AND loc.TenantId = cat.TenantId
            )
            AND (
              (cm.invType = N'ايرادات' AND cm.inOut = N'in'
                AND cat.ExpINType = N'ايرادات' AND cat.CatName = N'معادلة')
              OR (
                cm.invType = N'مصروفات' AND cm.inOut = N'out' AND cat.ExpINType = N'مصروفات'
                AND (
                  cat.CatName LIKE N'%سلف%'
                  OR EXISTS (
                    SELECT 1 FROM dbo.TblExpCatEmpMap map
                    INNER JOIN dbo.TblEmp e ON e.EmpID = map.EmpID AND e.TenantId = cat.TenantId
                    WHERE map.ExpINID = cm.ExpINID AND map.TxnKind = N'advance' AND map.IsActive = 1
                  )
                )
                AND EXISTS (
                  SELECT 1
                  FROM dbo.TblCashMove peer WITH (UPDLOCK, HOLDLOCK)
                  INNER JOIN dbo.TblExpINCat peerCat ON peerCat.ExpINID = peer.ExpINID AND peerCat.TenantId = cat.TenantId
                  WHERE peer.ID > cm.ID AND peer.BranchID = cm.BranchID
                    AND peer.invType = N'ايرادات' AND peer.inOut = N'in'
                    AND peerCat.ExpINType = N'ايرادات' AND peerCat.CatName = N'معادلة'
                    AND peer.invDate = cm.invDate AND peer.invTime = cm.invTime
                    AND (peer.BusinessDayID = cm.BusinessDayID OR (peer.BusinessDayID IS NULL AND cm.BusinessDayID IS NULL))
                    AND (peer.ShiftMoveID = cm.ShiftMoveID OR (peer.ShiftMoveID IS NULL AND cm.ShiftMoveID IS NULL))
                    AND peer.PaymentMethodID = cm.PaymentMethodID
                    AND peer.GrandTolal = cm.GrandTolal AND cm.GrandTolal > 0
                    AND ${liveCashMovePredicate('peer')}
                )
              )
            )
        ) SET @protectedDeduction = 1;

        -- Optional schema branch; typed deduction protected even if amount/date stale or peer absent.
        IF @protectedDeduction = 0 AND OBJECT_ID(N'dbo.TblEmpLedgerEntry', N'U') IS NOT NULL
          EXEC sys.sp_executesql N'
            IF EXISTS (
              SELECT 1
              FROM dbo.TblCashMove cm WITH (UPDLOCK, HOLDLOCK)
              INNER JOIN dbo.TblEmpLedgerEntry ledger WITH (UPDLOCK, HOLDLOCK)
                ON ledger.BranchID = cm.BranchID
                AND (ledger.CashMoveID = cm.ID OR (ledger.RefType = N''TblCashMove'' AND ledger.RefID = cm.ID))
              INNER JOIN dbo.TblEmp e ON e.EmpID = ledger.EmpID
              WHERE cm.ID = @id AND ${liveCashMovePredicate('cm')}
                AND ledger.EntryReason = N''deduction'' AND ledger.EntryDirection = N''debit''
                AND ISNULL(ledger.IsVoided, 0) = 0
                AND EXISTS (
                  SELECT 1 FROM dbo.Location loc
                  WHERE loc.LegacyBranchId = cm.BranchID AND loc.TenantId = e.TenantId
                )
            ) SET @blocked = 1;',
            N'@id int, @blocked int OUTPUT',
            @id = @cashMoveId, @blocked = @protectedDeduction OUTPUT;
      END;
      SELECT @linkedTransfer AS LinkedTransfer, @protectedDeduction AS ProtectedDeduction;
    `);
  if (found.recordset[0]?.LinkedTransfer === 1) throw new LinkedPaymentTransferChangeError();
  if (found.recordset[0]?.ProtectedDeduction === 1) throw new DeductionSingleMovementChangeError();
  await assertProductPayoutCashCanMutate(tx,cashMoveId);
  try { await new sql.Request(tx).input('cashMoveId',sql.Int,cashMoveId).query(EMPLOYEE_SETTLEMENT_SINGLE_LEG_GUARD_SQL + '\n' + EMPLOYEE_REPAYMENT_SINGLE_LEG_GUARD_SQL); }
  catch(err){if(Number((err as {number?:number})?.number)===51008) throw Object.assign(new Error('لا يمكن تعديل أو حذف حركة رد سلفة مرتبطة؛ استخدم إلغاء رد السلفة'),{statusCode:409}); if(Number((err as {number?:number})?.number)===51007) throw Object.assign(new Error('لا يمكن تعديل أو حذف طرف من تسوية موظف بين الفروع'),{statusCode:409});throw err;}
}
