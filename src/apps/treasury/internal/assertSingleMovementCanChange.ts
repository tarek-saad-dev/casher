import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';

/** Same command guard for even generic cash/ledger deletion paths. */
export const EMPLOYEE_SETTLEMENT_SINGLE_LEG_GUARD_SQL = `IF OBJECT_ID(N'dbo.TblEmpBranchSettlement',N'U') IS NOT NULL
  EXEC sys.sp_executesql N'IF EXISTS(
    SELECT 1 FROM dbo.TblEmpBranchSettlement WITH (UPDLOCK,HOLDLOCK)
    WHERE SourceCashMoveID=@id OR DestCashMoveID=@id)
    THROW 51007,N''لا يمكن تعديل أو حذف طرف من تسوية موظف بين الفروع'',1;',
    N'@id int',@id=@cashMoveId;`;

export const LINKED_TRANSFER_CHANGE_ERROR =
  'لا يمكن تعديل أو حذف أو عكس طرف واحد من تحويل طرق الدفع؛ لازم الطرفين يفضلوا مرتبطين.';

export class LinkedPaymentTransferChangeError extends Error {
  readonly statusCode = 409;
  constructor() {
    super(LINKED_TRANSFER_CHANGE_ERROR);
    this.name = 'LinkedPaymentTransferChangeError';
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
    .query<{ LinkedTransfer: number }>(`
      SELECT TOP (1) 1 AS LinkedTransfer
      FROM dbo.TreasuryMovementRegistry WITH (UPDLOCK, HOLDLOCK)
      WHERE CashMoveId = @cashMoveId
        AND Kind IN (N'transfer_in', N'transfer_out')
        AND TransferGroupKey LIKE N'treasury.transfer:%'
    `);
  if (found.recordset[0]?.LinkedTransfer === 1) throw new LinkedPaymentTransferChangeError();
  try { await new sql.Request(tx).input('cashMoveId',sql.Int,cashMoveId).query(EMPLOYEE_SETTLEMENT_SINGLE_LEG_GUARD_SQL); }
  catch(err){if(Number((err as {number?:number})?.number)===51007) throw Object.assign(new Error('لا يمكن تعديل أو حذف طرف من تسوية موظف بين الفروع'),{statusCode:409});throw err;}
}
