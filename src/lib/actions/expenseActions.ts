/**
 * Expense domain actions — single execution path.
 */

import { assertSingleMovementCanChange } from '@/apps/treasury/internal/assertSingleMovementCanChange';
import { sql } from '@/lib/db';
import {
  findPairedDeductionSettlementId,
  syncPairedDeductionSettlement,
} from '@/lib/actions/deductionSettlementPairing';
import {
  deleteCashMoveWithLinkedLedgerEntries,
  type DeleteCashMoveWithLedgerResult,
} from '@/lib/services/cashMoveHardDeleteService';
import {
  formatLedgerEntryDate,
  maybeSyncAdvanceLedgerForExpenseCashMove,
} from '@/lib/services/employeeLedgerDualWrite';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';
import { resolveLegacyBranchTenantId } from '@/platform/masterData/tenantScope';

export interface ExpenseSnapshot {
  ID: number;
  invID: number | null;
  invDate: string | Date;
  invType: string;
  inOut: string;
  ExpINID: number;
  GrandTolal: number;
  PaymentMethodID: number;
  Notes: string | null;
  ShiftMoveID: number | null;
  BranchID: number;
  BusinessDayID: number | null;
  EditHistory: unknown;
}

export interface UpdateExpenseInput {
  expINID: number;
  grandTotal: number;
  paymentMethodId: number;
  notes?: string | null;
  editedByUserId: number;
  editedByUserName: string;
}

export async function getExpenseSnapshot(
  transaction: sql.Transaction,
  id: number,
): Promise<ExpenseSnapshot | null> {
  const result = await new sql.Request(transaction)
    .input('id', sql.Int, id)
    .query(`
      SELECT TOP 1
        ID, invID, invDate, invType, inOut, ExpINID, GrandTolal, PaymentMethodID,
        Notes, ShiftMoveID, BranchID, BusinessDayID, EditHistory
      FROM dbo.TblCashMove
      WHERE ID = @id AND invType = N'مصروفات'
        AND ${liveCashMovePredicate()}
    `);
  return result.recordset[0] || null;
}

export async function updateExpense(
  transaction: sql.Transaction,
  id: number,
  input: UpdateExpenseInput,
  activeBranchId?: number,
): Promise<ExpenseSnapshot> {
  const current = await getExpenseSnapshot(transaction, id);
  if (!current) throw new Error('المصروف غير موجود');
  if (
    activeBranchId != null &&
    Number(current.BranchID) !== Number(activeBranchId)
  ) {
    throw new Error('غير موجود');
  }
  await assertSingleMovementCanChange(transaction, id);

  const editEntry = {
    editedAt: new Date().toISOString(),
    editedBy: input.editedByUserName,
    userId: input.editedByUserId,
    changes: {
      expINID: { old: current.ExpINID, new: input.expINID },
      grandTotal: { old: current.GrandTolal, new: input.grandTotal },
      paymentMethodId: { old: current.PaymentMethodID, new: input.paymentMethodId },
      notes: { old: current.Notes, new: input.notes ?? null },
    },
  };

  let editHistory: any[] = [];
  if (current.EditHistory) {
    try {
      editHistory = JSON.parse(String(current.EditHistory));
    } catch {
      editHistory = [];
    }
  }
  editHistory.push(editEntry);

  await new sql.Request(transaction)
    .input('id', sql.Int, id)
    .input('expINID', sql.Int, input.expINID)
    .input('grandTotal', sql.Decimal(10, 2), input.grandTotal)
    .input('paymentMethodId', sql.Int, input.paymentMethodId)
    .input('notes', sql.NVarChar(sql.MAX), input.notes || null)
    .input('editHistory', sql.NVarChar(sql.MAX), JSON.stringify(editHistory))
    .query(`
      UPDATE dbo.TblCashMove
      SET ExpINID = @expINID,
          GrandTolal = @grandTotal,
          PaymentMethodID = @paymentMethodId,
          Notes = @notes,
          EditHistory = @editHistory
      WHERE ID = @id AND invType = N'مصروفات'
        AND ${liveCashMovePredicate()}
    `);

  const updated = await getExpenseSnapshot(transaction, id);
  if (!updated) throw new Error('فشل تحديث المصروف');

  await maybeSyncAdvanceLedgerForExpenseCashMove(
    { request: () => new sql.Request(transaction) },
    transaction,
    {
      cashMoveId: id,
      expINID: Number(updated.ExpINID),
      entryDate: formatLedgerEntryDate(updated.invDate),
      amount: Number(updated.GrandTolal),
      createdByUserId: input.editedByUserId,
    },
  );

  // Keep paired "معادلة" income in sync so cash books stay balanced.
  // Match against the pre-update snapshot (amount/time/shift), then write new values.
  const empNameRes = await new sql.Request(transaction)
    .input('expINID', sql.Int, updated.ExpINID)
    .query(`
      SELECT TOP 1 e.EmpName
      FROM dbo.TblExpCatEmpMap m
      INNER JOIN dbo.TblEmp e ON e.EmpID = m.EmpID
      WHERE m.ExpINID = @expINID AND m.TxnKind = N'advance'
      ORDER BY m.ModifiedDate DESC, m.ID DESC
    `);
  const employeeName = (empNameRes.recordset[0]?.EmpName as string | undefined) ?? null;

  await syncPairedDeductionSettlement(transaction, current, {
    grandTotal: Number(updated.GrandTolal),
    paymentMethodId: Number(updated.PaymentMethodID),
    employeeName,
  });

  return updated;
}

export async function updateExpenseCategory(
  transaction: sql.Transaction,
  id: number,
  expINID: number,
  activeBranchId?: number,
  createdByUserId?: number | null,
): Promise<ExpenseSnapshot> {
  const current = await getExpenseSnapshot(transaction, id);
  if (!current) throw new Error('المصروف غير موجود');
  if (
    activeBranchId != null &&
    Number(current.BranchID) !== Number(activeBranchId)
  ) {
    throw new Error('غير موجود');
  }
  await assertSingleMovementCanChange(transaction, id);

  if (current.invType !== 'مصروفات' || current.inOut !== 'out') {
    throw new Error('هذه المعاملة ليست مصروف');
  }

  const rowTenantId = await resolveLegacyBranchTenantId(Number(current.BranchID), transaction);
  const catRes = await new sql.Request(transaction)
    .input('expinid', sql.Int, expINID)
    .input('tenantId', sql.UniqueIdentifier, rowTenantId)
    .query(`SELECT 1 FROM dbo.TblExpINCat WHERE ExpINID = @expinid AND TenantId = @tenantId AND ExpINType = N'مصروفات'`);
  if (catRes.recordset.length === 0) {
    throw new Error('الفئة المحددة غير موجودة أو ليست فئة مصروفات');
  }

  await new sql.Request(transaction)
    .input('id', sql.Int, id)
    .input('expinid', sql.Int, expINID)
    .query(`UPDATE dbo.TblCashMove SET ExpINID = @expinid WHERE ID = @id AND invType = N'مصروفات'
        AND ${liveCashMovePredicate()}`);

  const updated = await getExpenseSnapshot(transaction, id);
  if (!updated) throw new Error('فشل تحديث تصنيف المصروف');

  await maybeSyncAdvanceLedgerForExpenseCashMove(
    { request: () => new sql.Request(transaction) },
    transaction,
    {
      cashMoveId: id,
      expINID: Number(updated.ExpINID),
      entryDate: formatLedgerEntryDate(updated.invDate),
      amount: Number(updated.GrandTolal),
      createdByUserId: createdByUserId ?? null,
    },
  );

  return updated;
}

export type DeleteExpenseResult = Extract<DeleteCashMoveWithLedgerResult, { deleted: true }> & {
  settlementDeleted: boolean;
  settlementCashMoveId: number | null;
  settlementLedgerDeletedCount: number;
};

export async function deleteExpense(
  transaction: sql.Transaction,
  id: number,
  activeBranchId: number | undefined,
  options: { tenantId: string; userId: number; idempotencyKey?: string },
): Promise<DeleteExpenseResult> {
  const existing = await getExpenseSnapshot(transaction, id);
  if (!existing) {
    throw new Error('المصروف غير موجود أو تم حذفه');
  }
  if (
    activeBranchId != null &&
    Number(existing.BranchID) !== Number(activeBranchId)
  ) {
    throw new Error('غير موجود');
  }
  await assertSingleMovementCanChange(transaction, id);

  const { buildStaffActorContext } = await import('@/lib/bookingSchedulingComposition');
  const { assertLegacyBranchInTenant, isTenantContextError, requireActorTenantId } = await import(
    '@/platform/tenant/tenantContext'
  );
  const { buildTreasuryWritePorts } = await import('@/lib/treasuryComposition');
  const { reverseTreasuryOwnedMovement } = await import(
    '@/apps/treasury/application/reverseTreasuryMovement'
  );

  const actor = await buildStaffActorContext(options.userId, options.tenantId);
  const tenantId = requireActorTenantId(actor, 'deleteExpense');
  try {
    await assertLegacyBranchInTenant(tenantId, Number(existing.BranchID), { executor: transaction });
  } catch (err) {
    if (isTenantContextError(err)) throw new Error('غير موجود');
    throw err;
  }
  const owned = await new sql.Request(transaction)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .input('cashMoveId', sql.Int, id)
    .query(`
      SELECT TOP 1 IdempotencyKey FROM dbo.TreasuryMovementRegistry
      WHERE TenantId = @tenantId AND CashMoveId = @cashMoveId AND Kind <> 'reverse'
    `);

  if (owned.recordset.length > 0) {
    const ports = await buildTreasuryWritePorts(actor);
    const reversed = await reverseTreasuryOwnedMovement(transaction, ports, {
      cashMoveId: id,
      idempotencyKey: options.idempotencyKey ?? `expense.reverse:${id}`,
      reason: 'delete',
    });
    return {
      deleted: true,
      ledgerDeletedCount: reversed.ledgerVoidedCount,
      settlementDeleted: false,
      settlementCashMoveId: null,
      settlementLedgerDeletedCount: 0,
    };
  }

  // Resolve paired settlement BEFORE deleting the expense (needs amount/shift/time).
  const settlementCashMoveId = await findPairedDeductionSettlementId(transaction, existing);

  const result = await deleteCashMoveWithLinkedLedgerEntries(transaction, id);
  if (!result.deleted) {
    throw new Error('المصروف غير موجود أو تم حذفه');
  }

  let settlementDeleted = false;
  let settlementLedgerDeletedCount = 0;
  if (settlementCashMoveId != null) {
    const settlementResult = await deleteCashMoveWithLinkedLedgerEntries(
      transaction,
      settlementCashMoveId,
    );
    if (!settlementResult.deleted) {
      throw new Error('تم العثور على إيراد المعادلة لكن فشل حذفه — تم التراجع عن العملية');
    }
    settlementDeleted = true;
    settlementLedgerDeletedCount = settlementResult.ledgerDeletedCount;
  }

  return {
    ...result,
    settlementDeleted,
    settlementCashMoveId,
    settlementLedgerDeletedCount,
  };
}
