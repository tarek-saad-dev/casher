/**
 * Income / revenue domain actions — single execution path.
 */

import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';
import {assertNoDirectUnifiedExpenseMutation} from '@/lib/reports/unifiedEmployeeExpenseMutationGuardDraft';
import { assertSingleMovementCanChange } from '@/apps/treasury/internal/assertSingleMovementCanChange';
import { sql } from '@/lib/db';
import {
  deleteCashMoveWithLinkedLedgerEntries,
  type DeleteCashMoveWithLedgerResult,
} from '@/lib/services/cashMoveHardDeleteService';
import { reverseTreasuryOwnedMovement } from '@/apps/treasury/application/reverseTreasuryMovement';
import { buildStaffActorContext } from '@/lib/bookingSchedulingComposition';
import {
  assertLegacyBranchInTenant,
  isTenantContextError,
  requireActorTenantId,
} from '@/platform/tenant/tenantContext';
import { buildTreasuryWritePorts } from '@/lib/treasuryComposition';
import { syncEmployeeFundingFromCashMove } from '@/lib/services/employeeLedgerFundingSyncService';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';
import { resolveLegacyBranchTenantId } from '@/platform/masterData/tenantScope';
import type { EmployeeFundingSyncResult } from '@/lib/services/employeeLedgerFundingSyncService';

export interface IncomeSnapshot {
  ID: number;
  invID: number | null;
  invDate: string | Date;
  invType: string;
  ExpINID: number;
  GrandTolal: number;
  PaymentMethodID: number;
  Notes: string | null;
  ShiftMoveID: number | null;
  BranchID: number;
  BusinessDayID: number | null;
  IsEmployeePayrollIncome?: boolean | number;
}

export interface UpdateIncomeInput {
  invDate: string;
  amount: number;
  expInId: number;
  paymentMethodId: number;
  notes?: string | null;
  shiftMoveId?: number | null;
  createdByUserId?: number | null;
}

export async function getIncomeSnapshot(
  transaction: sql.Transaction,
  id: number,
): Promise<IncomeSnapshot | null> {
  const result = await new sql.Request(transaction)
    .input('id', sql.Int, id)
    .query(`
      SELECT TOP 1
        ID, invID, invDate, invType, ExpINID, GrandTolal, PaymentMethodID,
        Notes, ShiftMoveID, BranchID, BusinessDayID,
        ISNULL(IsEmployeePayrollIncome, 0) AS IsEmployeePayrollIncome
      FROM dbo.TblCashMove
      WHERE ID = @id AND invType = N'ايرادات'
        AND ${liveCashMovePredicate()}
    `);
  return result.recordset[0] || null;
}

export interface UpdateIncomeResult {
  snapshot: IncomeSnapshot;
  fundingSync: EmployeeFundingSyncResult;
}

/** The row as it is, the row the update would leave behind, and the date the write would store. */
export interface IncomeUpdateProjection {
  before: IncomeSnapshot;
  after: IncomeSnapshot;
  invDate: Date;
}

/**
 * Everything an income edit checks, without the edit: the row exists and belongs to the branch, the
 * movement may still change, the date parses, and the category and payment method exist in the
 * row's tenant. Returns the row before and the row it would become, so a dry run can show both
 * while running the same gates the real edit runs. updateIncome calls this too, so there is one
 * copy of the rules.
 */
export async function validateIncomeUpdate(
  transaction: sql.Transaction,
  id: number,
  input: UpdateIncomeInput,
  activeBranchId?: number,
): Promise<IncomeUpdateProjection> {
  const before = await getIncomeSnapshot(transaction, id);
  if (!before) throw new Error('الإيراد غير موجود');
  if (
    activeBranchId != null &&
    Number(before.BranchID) !== Number(activeBranchId)
  ) {
    throw new Error('غير موجود');
  }
  await assertSingleMovementCanChange(transaction, id);

  const parsedDate = new Date(input.invDate);
  if (isNaN(parsedDate.getTime())) throw new Error(`تاريخ غير صالح: ${input.invDate}`);

  const rowTenantId = await resolveLegacyBranchTenantId(Number(before.BranchID), transaction);

  // Validate category
  const catRes = await new sql.Request(transaction)
    .input('expInId', sql.Int, input.expInId)
    .input('tenantId', sql.UniqueIdentifier, rowTenantId)
    .query(`SELECT 1 FROM dbo.TblExpINCat WHERE ExpINID = @expInId AND TenantId = @tenantId AND ISNULL(LTRIM(RTRIM(CatName)), N'') COLLATE Latin1_General_100_BIN2 <> N'معادلة'`);
  if (catRes.recordset.length === 0) throw new Error('تصنيف الإيراد غير موجود أو مخصص للمراجعة التاريخية');

  // Validate payment method
  const pmRes = await new sql.Request(transaction)
    .input('pmId', sql.Int, input.paymentMethodId)
    .input('tenantId', sql.UniqueIdentifier, rowTenantId)
    .query(`SELECT 1 FROM dbo.TblPaymentMethods WHERE PaymentID = @pmId AND TenantId = @tenantId`);
  if (pmRes.recordset.length === 0) throw new Error('طريقة الدفع غير موجودة');

  const after: IncomeSnapshot = {
    ...before,
    invDate: parsedDate.toISOString().slice(0, 10),
    ExpINID: input.expInId,
    GrandTolal: input.amount,
    PaymentMethodID: input.paymentMethodId,
    Notes: input.notes?.trim() || null,
  };

  return { before, after, invDate: parsedDate };
}

export async function updateIncome(
  transaction: sql.Transaction,
  id: number,
  input: UpdateIncomeInput,
  activeBranchId?: number,
): Promise<UpdateIncomeResult> {
  await assertNoDirectUnifiedExpenseMutation(transaction,id);
  const { invDate: parsedDate } = await validateIncomeUpdate(transaction, id, input, activeBranchId);

  await new sql.Request(transaction)
    .input('id', sql.Int, id)
    .input('invDate', sql.Date, parsedDate)
    .input('expInId', sql.Int, input.expInId)
    .input('amount', sql.Decimal(10, 2), input.amount)
    .input('notes', sql.NVarChar(sql.MAX), input.notes?.trim() || null)
    .input('paymentMethodId', sql.Int, input.paymentMethodId)
    .input('shiftMoveId', sql.Int, input.shiftMoveId ?? null)
    .query(`
      UPDATE dbo.TblCashMove
      SET
        invDate = @invDate,
        ExpINID = @expInId,
        GrandTolal = @amount,
        Notes = @notes,
        PaymentMethodID = @paymentMethodId,
        ShiftMoveID = COALESCE(@shiftMoveId, ShiftMoveID)
      WHERE ID = @id AND invType = N'ايرادات'
        AND ${liveCashMovePredicate()}
    `);

  const updated = await getIncomeSnapshot(transaction, id);
  if (!updated) throw new Error('فشل تحديث الإيراد');

  // Same sync as create — upsert/delete employee_funding so ledger stays in sync on edit
  const fundingSync = await syncEmployeeFundingFromCashMove(transaction, id, {
    createdByUserId: input.createdByUserId ?? null,
  });

  return { snapshot: updated, fundingSync };
}

export async function deleteIncome(
  transaction: sql.Transaction,
  id: number,
  activeBranchId: number | undefined,
  options: { tenantId: string; userId: number; idempotencyKey?: string },
): Promise<Extract<DeleteCashMoveWithLedgerResult, { deleted: true }>> {
  let existing = await getIncomeSnapshot(transaction, id);
  const wasLive=Boolean(existing);
  if(!existing&&UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE){
    // Only exact linked replay can proceed for a reversed income; no repair.
    const prior=await new sql.Request(transaction).input('id',sql.Int,id).query(`
      SELECT TOP(2) ID,invID,invDate,invType,ExpINID,GrandTolal,PaymentMethodID,Notes,ShiftMoveID,BranchID,BusinessDayID
      FROM dbo.TblCashMove WITH(UPDLOCK,HOLDLOCK) WHERE ID=@id AND invType=N'ايرادات' AND IsReversed=1 AND ReversalOfCashMoveId IS NULL;`);
    if(prior.recordset.length===1)existing=prior.recordset[0] as IncomeSnapshot;
  }
  if (!existing) {
    throw new Error('الإيراد غير موجود أو تم حذفه');
  }
  if (
    activeBranchId != null &&
    Number(existing.BranchID) !== Number(activeBranchId)
  ) {
    throw new Error('غير موجود');
  }
  if(wasLive)await assertSingleMovementCanChange(transaction, id);

  const actor = await buildStaffActorContext(options.userId, options.tenantId);
  const tenantId = requireActorTenantId(actor, 'deleteIncome');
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


  const original=existing;
  const registryOwned=owned.recordset.length>0;
  if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE){
    const ports=await buildTreasuryWritePorts(actor);
    const {executeUnifiedCashCreditReversalDraft}=await import('@/lib/reports/unifiedEmployeeCashCreditReversalDraft');
    const idempotencyKey=options.idempotencyKey??`income.reverse:${id}`;
    const linked=await executeUnifiedCashCreditReversalDraft(transaction,{
      tenantId,branchId:Number(original.BranchID),cashMoveId:id,actorUserId:options.userId,idempotencyKey,reason:'delete',
      authorize:async()=>{
        const {loadCashMoveOwnership,authorizeFinancialMutation}=await import('@/lib/branch/financialOwnership');
        const current=await loadCashMoveOwnership(id,transaction);
        if(!current||current.branchId!==Number(original.BranchID)||!(await authorizeFinancialMutation(options.userId,current)).ok)throw Error('صلاحية تصحيح الإيراد غير متاحة');
      },
      verifyOperationalContext:async()=>{
        const c=await ports.calendar.resolveFinancialWriteContext(transaction,ports.actor,{locationId:Number(original.BranchID)});
        const date=original.invDate instanceof Date?original.invDate.toISOString().slice(0,10):String(original.invDate).slice(0,10);
        // Existing direct employee funding/tip intentionally has no shift.
        // Preserve it only for same open day; never invent an original shift.
        const exactShift=original.ShiftMoveID==null&&!registryOwned||(c.scope==='SHIFT'&&c.shiftInstanceId===original.ShiftMoveID);
        if(!exactShift||c.businessDayId!==original.BusinessDayID||c.businessDate!==date)throw Object.assign(new Error('تصحيح تمويل الموظف يتطلب نفس اليوم والوردية التي نشأت فيها الحركة'),{statusCode:409});
      },
      postCanonicalReverse:async()=>{
        if(registryOwned)return reverseTreasuryOwnedMovement(transaction,ports,{cashMoveId:id,idempotencyKey,reason:'delete',unifiedEvidenceHandled:true});
        const {postLegacyCapturedIncomeReturnDraft}=await import('@/apps/treasury/internal/reverseLegacyCapturedIncomeDraft');
        return postLegacyCapturedIncomeReturnDraft(transaction,{tenantId,branchId:Number(original.BranchID),cashMoveId:id,actorUserId:options.userId,idempotencyKey,reason:'delete'});
      },
    });
    if(linked)return {deleted:true,ledgerDeletedCount:linked.ledgerVoidedCount};
    const unknown=await new sql.Request(transaction).input('cash',sql.Int,id).query(`SELECT TOP(1) ID FROM dbo.TblEmpLedgerEntry WITH(UPDLOCK,HOLDLOCK) WHERE (CashMoveID=@cash OR(RefType=N'TblCashMove' AND RefID=@cash)) AND EntryReason IN(N'employee_funding',N'tip',N'advance_repayment')`);
    if(unknown.recordset.length)throw Object.assign(new Error('يحتاج مراجعة: الإيراد مرتبط بموظف بدون مصدر تصحيح مثبت'),{statusCode:409});
  }
  if(registryOwned){
    if(!wasLive)throw Error('تعذر إثبات طلب عكس الإيراد السابق');
    const ports=await buildTreasuryWritePorts(actor);
    const reversed=await reverseTreasuryOwnedMovement(transaction,ports,{cashMoveId:id,idempotencyKey:options.idempotencyKey??`income.reverse:${id}`,reason:'delete'});
    return{deleted:true,ledgerDeletedCount:reversed.ledgerVoidedCount};
  }

  if(!wasLive)throw Error('تعذر إثبات طلب عكس الإيراد السابق');
  await assertNoDirectUnifiedExpenseMutation(transaction,id);
  const result = await deleteCashMoveWithLinkedLedgerEntries(transaction, id);
  if (!result.deleted) {
    throw new Error('الإيراد غير موجود أو تم حذفه');
  }

  return result;
}
