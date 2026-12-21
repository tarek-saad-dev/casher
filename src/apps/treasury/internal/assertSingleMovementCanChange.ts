import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';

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
    .query<{ LinkedTransfer: number; LinkedDeduction: number }>(`
      SELECT TOP (1) 1 AS LinkedTransfer
      FROM dbo.TreasuryMovementRegistry WITH (UPDLOCK, HOLDLOCK)
      WHERE CashMoveId = @cashMoveId
        AND Kind IN (N'transfer_in', N'transfer_out')
        AND TransferGroupKey LIKE N'treasury.transfer:%';
      IF OBJECT_ID(N'dbo.TreasuryDeductionOffsetLeg',N'U') IS NOT NULL
        EXEC sys.sp_executesql N'SELECT TOP (1) 1 AS LinkedDeduction FROM dbo.TreasuryDeductionOffsetLeg WITH (UPDLOCK, HOLDLOCK)
          WHERE CashMoveId = @id', N'@id int', @id=@cashMoveId;
    `);
  const sets = found.recordsets as unknown as Array<Array<{ LinkedDeduction?: number }>> | undefined;
  if (sets?.[1]?.[0]?.LinkedDeduction === 1) {
    const error = new Error('لا يمكن تعديل طرف واحد من تسوية خصم مرتبطة.') as Error & { statusCode: number };
    error.statusCode = 409;
    throw error;
  }
  if (found.recordset[0]?.LinkedTransfer === 1) throw new LinkedPaymentTransferChangeError();
}

/** Protect the actual secondary cash target or employee proof, not just the primary command ID. */
export class LinkedDeductionOffsetChangeError extends Error {
  readonly statusCode = 409;
  constructor() { super('لا يمكن تعديل حركة أو قيد مرتبط بتسوية خصم.'); }
}
export async function assertDeductionOffsetLegCanChange(tx: Transaction, cashMoveId: number): Promise<void> {
  const found = await new sql.Request(tx).input('cashMoveId',sql.Int,cashMoveId).query<{ LinkedDeduction: number }>(`
    IF OBJECT_ID(N'dbo.TreasuryDeductionOffsetLeg',N'U') IS NOT NULL
      EXEC sys.sp_executesql N'SELECT TOP(1) 1 AS LinkedDeduction FROM dbo.TreasuryDeductionOffsetLeg
        WITH(UPDLOCK,HOLDLOCK) WHERE CashMoveId=@id', N'@id int', @id=@cashMoveId;
  `);
  if (found.recordset?.[0]?.LinkedDeduction === 1) {
    throw new LinkedDeductionOffsetChangeError();
  }
}
