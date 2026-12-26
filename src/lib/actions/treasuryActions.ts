/**
 * Treasury domain actions — single execution path for transfer and close-day.
 *
 * All operations run inside a transaction passed from the audit wrapper.
 */

import { sql } from '@/lib/db';
import { getCairoInvTimeDotStr } from '@/lib/businessDate';
import { lockOperationalWrite } from '@/modules/operations/infra/businessDayLock';
import { findMatchingTransferReplay, postTransferPair, type TransferPairResult } from '@/apps/treasury/internal/postTransferPair';
import { TreasuryIdempotencyConflictError } from '@/apps/treasury/internal/idempotencyStore';
import { INTERNAL_PAYMENT_TRANSFER_CATEGORY } from '@/lib/treasury/internalPaymentTransferSql';
import type { TreasuryWritePorts } from '@/lib/treasuryComposition';
import { now as businessClockNow } from '@/modules/operations/clock/BusinessClock';
import { formatLegacyEndTime } from '@/modules/operations/infra/shiftMoveRecord';
import { requireMasterDataTenantId } from '@/platform/masterData/tenantScope';
import { verifyCloseReconciliations } from '@/lib/treasury/verifyCloseReconciliation';

export interface TreasuryTransferInput {
  amount: number;
  fromPaymentMethodId: number;
  toPaymentMethodId: number;
  notes?: string;
  /** Explicit past-date transfer — mutually exclusive with the current business day. */
  transferDate?: string;
  /** Current business-day date (from gated session context) — used when transferDate is absent. */
  invDate?: string;
  /** Branch-scoped open shift, if any. Not required for past-date transfers. */
  shiftMoveId?: number | null;
  userId: number;
  requestId?: string;
  /** Never trust browser branchId — always resolved from gated session context or explicit past-date resolution. */
  branchId: number;
  /** Nullable only for legacy — new writes should always resolve a real business day. */
  businessDayId: number | null;
  /** Stable idempotency scope for the transfer pair. */
  transferGroupKey: string;
  treasuryPorts: TreasuryWritePorts;
}

export interface TreasuryTransferResult {
  expenseId: number;
  incomeId: number;
  expenseInvID: number;
  incomeInvID: number;
  amount: number;
  fromPaymentMethodId: number;
  toPaymentMethodId: number;
  fromPaymentMethod: string;
  toPaymentMethod: string;
  notes: string;
  transferDate: string | Date;
  shiftMoveId: number | null;
}

export interface CloseDayInput {
  newDay: string;
  branchId: number;
  shiftMoveId?: number;
  reconciliations: Array<{
    paymentMethodId: number | null;
    systemAmount: number;
    countedAmount: number;
    notes?: string;
  }>;
  closedByUserId: number;
}

export interface CloseDayReconRow {
  id: number;
  paymentMethodId: number | null;
  systemAmount: number;
  countedAmount: number;
  variance: number;
  variancePercentage: number;
  status: 'acceptable' | 'warning' | 'critical';
  paymentMethodName: string;
  notes: string | null;
}

export interface CloseDayResult {
  newDay: string;
  reconciliationIds: number[];
  variances: CloseDayReconRow[];
  closedByUserId: number;
}

export interface CloseShiftInput {
  shiftMoveId: number;
  /** Pre-resolved by the signed route; ownership and exact day are rechecked under locks. */
  businessDayId?: number;
  branchId: number;
  closedByUserId: number;
  reconciliations: Array<{
    paymentMethodId: number;
    systemAmount: number;
    countedAmount: number;
    notes?: string;
  }>;
}

export interface CloseShiftResult {
  shiftMoveId: number;
  businessDayId: number;
  reconciliationIds: number[];
  variances: CloseDayReconRow[];
  closedByUserId: number;
}

const VARIANCE_THRESHOLD = 50;

function getVarianceStatus(variance: number, systemAmount: number): CloseDayReconRow['status'] {
  const absVariance = Math.abs(variance);
  const percentage = systemAmount !== 0 ? (absVariance / Math.abs(systemAmount)) * 100 : 0;
  if (absVariance <= VARIANCE_THRESHOLD) return 'acceptable';
  if (systemAmount !== 0 && percentage <= 5) return 'warning';
  return 'critical';
}

export async function getPaymentMethodBalance(
  connection: sql.Transaction | sql.ConnectionPool,
  paymentMethodId: number,
  options: { branchId: number; newDay?: string; asOfDate?: string },
): Promise<number> {
  let query = `
    SELECT COALESCE(SUM(CASE WHEN inOut = N'in' THEN GrandTolal ELSE -GrandTolal END), 0) AS balance
    FROM dbo.TblCashMove
    WHERE PaymentMethodID = @pm AND BranchID = @branchId
  `;
  if (options?.asOfDate) {
    query += ` AND invDate < DATEADD(day, 1, CAST(@asOfDate AS DATE))`;
  } else if (options?.newDay !== undefined) {
    query += ` AND CAST(invDate AS DATE) = @day`;
  }
  const req = new sql.Request(connection).input('pm', sql.Int, paymentMethodId)
    .input('branchId', sql.Int, options.branchId);
  if (options?.asOfDate) {
    req.input('asOfDate', sql.Date, options.asOfDate);
  } else if (options?.newDay !== undefined) {
    req.input('day', sql.Date, options.newDay);
  }
  const result = await req.query(query);
  return result.recordset[0]?.balance ?? 0;
}

function throwWithStatus(message: string, statusCode: number): never {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  throw err;
}

export async function executeTreasuryTransfer(
  connection: sql.Transaction,
  input: TreasuryTransferInput,
): Promise<TreasuryTransferResult> {
  const {
    amount,
    fromPaymentMethodId,
    toPaymentMethodId,
    notes,
    transferDate,
    userId,
    requestId = 'unknown',
    branchId,
    businessDayId,
    transferGroupKey,
    treasuryPorts,
  } = input;

  const log = (msg: string, data?: unknown) => {
    console.log(`[transfer:${requestId}] ${msg}`, data ?? '');
  };
  const logError = (msg: string, err: unknown) => {
    console.error(`[transfer:${requestId}] ${msg}`, err);
  };

  log('Starting transfer', {
    amount,
    fromPaymentMethodId,
    toPaymentMethodId,
    transferDate: transferDate ?? 'current',
    userId,
  });

  if (!transferDate) {
    if (businessDayId == null) {
      throwWithStatus('لا يوجد يوم عمل مفتوح لهذا الفرع — يجب فتح يوم أولاً', 400);
    }
    await lockOperationalWrite(connection, {
      branchId,
      businessDayId,
      shiftSessionId: input.shiftMoveId,
      requireShift: true,
    });
  }

  // Branch, business day and (for current-day transfers) the shift are resolved by the
  // caller from gated session context — never trust browser branchId here.
  let invDate: Date | string;
  let shiftMoveID: number | null = input.shiftMoveId ?? null;
  let invTime: string;

  if (transferDate) {
    const inputDate = new Date(transferDate);
    if (isNaN(inputDate.getTime())) {
      throw new Error('تاريخ التحويل غير صالح');
    }
    const today = new Date();
    today.setHours(23, 59, 59, 999);
    if (inputDate > today) {
      throw new Error('لا يمكن التحويل لتاريخ في المستقبل');
    }
    invDate = inputDate;
    invTime = '12:00';
    log('Historical date resolved', { step: 'date-resolve:complete', invDate: invDate.toISOString().split('T')[0], invTime, branchId });
  } else {
    invDate = input.invDate ?? new Date();
    invTime = getCairoInvTimeDotStr();
    log('Current business day resolved', { invDate, businessDayId, branchId, shiftMoveID });
  }

  if (fromPaymentMethodId === toPaymentMethodId) {
    throwWithStatus('يجب اختيار طرق دفع مختلفة', 400);
  }

  // Validate payment methods exist
  log('Payment method lookup:start', { step: 'payment-method-lookup:start' });
  const masterTenantId = requireMasterDataTenantId(input.treasuryPorts.tenantId, 'treasury.transfer');
  const pmCheck = await new sql.Request(connection)
    .input('fromPmId', sql.Int, fromPaymentMethodId)
    .input('toPmId', sql.Int, toPaymentMethodId)
    .input('tenantId', sql.UniqueIdentifier, masterTenantId)
    .query(`
      SELECT PaymentID, PaymentMethod FROM dbo.TblPaymentMethods
      WHERE PaymentID IN (@fromPmId, @toPmId) AND TenantId = @tenantId
    `);
  log('Payment method lookup:complete', { step: 'payment-method-lookup:complete' });
  if (pmCheck.recordset.length !== 2) {
    throwWithStatus('إحدى طرق الدفع غير موجودة', 404);
  }

  const fromPm = pmCheck.recordset.find((pm) => pm.PaymentID === fromPaymentMethodId);
  const toPm = pmCheck.recordset.find((pm) => pm.PaymentID === toPaymentMethodId);

  // Data integrity: names must exist after validation
  if (!fromPm?.PaymentMethod || typeof fromPm.PaymentMethod !== 'string' || fromPm.PaymentMethod.trim().length === 0) {
    logError('Data integrity error: missing source payment method name', { fromPm });
    throw new Error('بيانات طريقة الدفع المصدر غير مكتملة');
  }
  if (!toPm?.PaymentMethod || typeof toPm.PaymentMethod !== 'string' || toPm.PaymentMethod.trim().length === 0) {
    logError('Data integrity error: missing destination payment method name', { toPm });
    throw new Error('بيانات طريقة الدفع الهدف غير مكتملة');
  }

  log('Payment methods resolved', { from: fromPm.PaymentMethod, to: toPm.PaymentMethod });

  const transferAmount = Number(amount);
  const transferNotes = notes?.trim() || `تحويل من ${fromPm.PaymentMethod} إلى ${toPm.PaymentMethod}`;
  const invDateStr = typeof invDate === 'string' ? invDate : invDate.toISOString().slice(0, 10);
  const expenseNotes = transferDate
    ? `تحويل إلى ${toPm.PaymentMethod}: ${transferNotes}`
    : `${transferNotes} (تحويل إلى ${toPm.PaymentMethod})`;
  const incomeNotes = transferDate
    ? `تحويل من ${fromPm.PaymentMethod}: ${transferNotes}`
    : `${transferNotes} (تحويل من ${fromPm.PaymentMethod})`;
  const transfer = {
    tenantId: input.treasuryPorts.tenantId, locationId: branchId, businessDayId: businessDayId!,
    businessDate: invDateStr, shiftInstanceId: shiftMoveID, amount: transferAmount,
    sourceRef: transferGroupKey, transferGroupKey, fromPaymentMethodId, toPaymentMethodId,
    expenseNotes, incomeNotes, invTime,
  };

  // A completed retry must not need funds already moved by that same operation.
  // Existing ownership/operational guards have already run.
  let pair: TransferPairResult | null;
  try {
    pair = await findMatchingTransferReplay(connection, transfer);
  } catch (error) {
    if (error instanceof TreasuryIdempotencyConflictError) {
      throwWithStatus('مرجع التحويل مستخدم لعملية مختلفة أو يحتاج مراجعة', 409);
    }
    throw error;
  }
  if (!pair) {
    const fromBalance = await getPaymentMethodBalance(connection, fromPaymentMethodId, { branchId, asOfDate: transferDate });
    if (fromBalance < amount) throwWithStatus('رصيد طريقة الدفع المصدر غير كافٍ', 409);

    // Don't accidentally pick a transfer fee, split clearing, or branch settlement.
    const ensureCategory = async (type: 'مصروفات' | 'ايرادات'): Promise<number> => {
      const request = () => new sql.Request(connection)
        .input('tenantId', sql.UniqueIdentifier, masterTenantId)
        .input('type', sql.NVarChar(20), type)
        .input('name', sql.NVarChar(200), INTERNAL_PAYMENT_TRANSFER_CATEGORY);
      const existing = await request().query(`
        SELECT TOP (1) ExpINID FROM dbo.TblExpINCat WITH (UPDLOCK, HOLDLOCK)
        WHERE TenantId = @tenantId AND ExpINType = @type AND CatName = @name ORDER BY ExpINID
      `);
      if (existing.recordset[0]) return Number(existing.recordset[0].ExpINID);
      const created = await request().query(`
        INSERT INTO dbo.TblExpINCat (TenantId, CatName, ExpINType)
        OUTPUT INSERTED.ExpINID VALUES (@tenantId, @name, @type)
      `);
      return Number(created.recordset[0].ExpINID);
    };
    const expenseCategoryId = await ensureCategory('مصروفات');
    const incomeCategoryId = await ensureCategory('ايرادات');
    pair = await postTransferPair(connection, input.treasuryPorts.actor, { ...transfer, expenseCategoryId, incomeCategoryId });
  }

  const expenseId = pair.expenseCashMoveId;
  const incomeId = pair.incomeCashMoveId;

  const invLookup = await new sql.Request(connection)
    .input('expenseId', sql.Int, expenseId)
    .input('incomeId', sql.Int, incomeId)
    .query(`
      SELECT ID, invID FROM dbo.TblCashMove WHERE ID IN (@expenseId, @incomeId)
    `);
  const expenseInvID = Number(
    invLookup.recordset.find((r: { ID: number }) => r.ID === expenseId)?.invID ?? 0,
  );
  const incomeInvID = Number(
    invLookup.recordset.find((r: { ID: number }) => r.ID === incomeId)?.invID ?? 0,
  );

  log('Transfer completed successfully', { expenseId, incomeId, idempotentReplay: pair.idempotentReplay });

  return {
    expenseId,
    incomeId,
    expenseInvID,
    incomeInvID,
    amount: transferAmount,
    fromPaymentMethodId: fromPaymentMethodId,
    toPaymentMethodId: toPaymentMethodId,
    fromPaymentMethod: fromPm.PaymentMethod,
    toPaymentMethod: toPm.PaymentMethod,
    notes: transferNotes,
    transferDate: transferDate || invDate,
    shiftMoveId: shiftMoveID,
  };
}

export async function closeTreasuryDay(
  connection: sql.Transaction,
  input: CloseDayInput,
): Promise<CloseDayResult> {
  const { newDay, branchId, reconciliations, closedByUserId } = input;

  // Resolve the business day ID from its date within the active branch
  const dayLookup = await new sql.Request(connection)
    .input('newDay', sql.Date, newDay)
    .input('branchId', sql.Int, branchId)
    .query(`
      SELECT TOP 2 ID FROM dbo.TblNewDay WITH (UPDLOCK, HOLDLOCK, ROWLOCK)
      WHERE NewDay = @newDay AND BranchID = @branchId
    `);
  if (dayLookup.recordset.length > 1) throwWithStatus('تعارض تعريف يوم العمل — راجع الخزنة', 409);
  const dayId = dayLookup.recordset[0]?.ID;
  if (!dayId) {
    throwWithStatus('لا يوجد يوم عمل مطابق للتاريخ المحدد في الفرع النشط',404);
  }

  // Idempotency guard: day-level recon only (ShiftMoveID IS NULL).
  // Shift-level rows must not block end-of-day close.
  // TblTreasuryCloseRecon.NewDay stores the day ID (int), not the date.
  const existingRecon = await new sql.Request(connection)
    .input('dayId', sql.Int, dayId)
    .query(`
      SELECT TOP 1 ID FROM dbo.TblTreasuryCloseRecon
      WHERE NewDay = @dayId AND ShiftMoveID IS NULL
    `);
  if (existingRecon.recordset.length > 0) {
    throwWithStatus('تم تقفيل هذا اليوم مسبقاً — لا يمكن إنشاء تسويات جديدة', 409);
  }

  // Lock held on exact day before amounts are recomputed; reject stale/partial inputs.
  const verified = await verifyCloseReconciliations(connection, { branchId, dayId, dayDate: newDay }, reconciliations);

  // Update TblNewDay status for this branch day only
  await new sql.Request(connection)
    .input('id', sql.Int, dayId)
    .input('branchId', sql.Int, branchId)
    .query(`
      UPDATE dbo.TblNewDay
      SET Status = 0
      WHERE ID = @id AND BranchID = @branchId
    `);

  const reconciliationIds: number[] = [];
  const variances: CloseDayReconRow[] = [];

  for (const recon of verified) {
    const variance = (Math.round(recon.countedAmount * 100) - Math.round(recon.systemAmount * 100)) / 100;
    const status = getVarianceStatus(variance, recon.systemAmount);

    const insertResult = await new sql.Request(connection)
      .input('dayId', sql.Int, dayId)
      .input('shiftMoveId', sql.Int, null) // day-level recon never stores ShiftMoveID
      .input('paymentMethodId', sql.Int, recon.paymentMethodId)
      .input('systemAmount', sql.Decimal(18, 2), recon.systemAmount)
      .input('countedAmount', sql.Decimal(18, 2), recon.countedAmount)
      .input('notes', sql.NVarChar, recon.notes || null)
      .input('closedByUserId', sql.Int, closedByUserId)
      .input('branchId', sql.Int, branchId)
      .query(`
        INSERT INTO [dbo].[TblTreasuryCloseRecon]
          ([NewDay], [ShiftMoveID], [PaymentMethodID], [SystemAmount], [CountedAmount], [Notes], [ClosedByUserID], [BranchID])
        VALUES
          (@dayId, @shiftMoveId, @paymentMethodId, @systemAmount, @countedAmount, @notes, @closedByUserId, @branchId);
        SELECT SCOPE_IDENTITY() AS ID;
      `);

    const reconId = insertResult.recordset[0].ID;
    reconciliationIds.push(reconId);

    const pmResult = await new sql.Request(connection)
      .input('paymentMethodId', sql.Int, recon.paymentMethodId)
      .query(`SELECT PaymentMethod FROM [dbo].[TblPaymentMethods] WHERE PaymentID = @paymentMethodId`);

    const paymentMethodName = pmResult.recordset[0]?.PaymentMethod || '';
    const variancePercentage = recon.systemAmount !== 0
      ? (variance / Math.abs(recon.systemAmount)) * 100
      : 0;

    variances.push({
      id: reconId,
      paymentMethodId: recon.paymentMethodId,
      systemAmount: recon.systemAmount,
      countedAmount: recon.countedAmount,
      variance,
      variancePercentage,
      status,
      paymentMethodName,
      notes: recon.notes || null,
    });
  }

  return {
    newDay,
    reconciliationIds,
    variances,
    closedByUserId,
  };
}

function shiftCloseError(message: string, statusCode: number): Error {
  return Object.assign(new Error(message), { statusCode });
}

/**
 * Cashier shift treasury close: save per-method recon for the shift and close
 * TblShiftMove. Does NOT close TblNewDay.
 */
export async function closeTreasuryShift(
  connection: sql.Transaction,
  input: CloseShiftInput,
): Promise<CloseShiftResult> {
  const { shiftMoveId, branchId, closedByUserId, reconciliations } = input;

  // The signed route pre-resolves the candidate day before opening the audit
  // transaction. Legacy internal callers can still resolve it with a short
  // READCOMMITTEDLOCK read; never retain an opposite-order shift S lock.
  let dayId = input.businessDayId;
  if (!Number.isSafeInteger(dayId) || dayId! <= 0) {
    const candidate = await new sql.Request(connection)
      .input('shiftMoveId', sql.Int, shiftMoveId)
      .query(`SELECT ID,UserID,BranchID,BusinessDayID FROM dbo.TblShiftMove WITH (READCOMMITTEDLOCK) WHERE ID=@shiftMoveId`);
    const shift=candidate.recordset[0];
    if(!shift)throw shiftCloseError('الوردية غير موجودة',404);
    if(Number(shift.BranchID)!==branchId)throw shiftCloseError('الوردية لا تنتمي للفرع النشط',403);
    if(Number(shift.UserID)!==closedByUserId)throw shiftCloseError('غير مصرح — يمكن تقفيل ورديتك فقط',403);
    dayId=Number(shift.BusinessDayID);
  }
  if (!Number.isSafeInteger(dayId) || dayId! <= 0) throw shiftCloseError('يوم الوردية غير صالح',409);
  // Acquire day→shift locks, as financial writes do. The day may already be
  // closed under the established historical reconciliation policy.
  const exactDayId=Number(dayId);
  const closeDay = await new sql.Request(connection).input('dayId', sql.Int, exactDayId).input('branchId', sql.Int, branchId).query(`
    SELECT ID, NewDay FROM dbo.TblNewDay WITH (UPDLOCK, HOLDLOCK, ROWLOCK)
    WHERE ID=@dayId AND BranchID=@branchId
  `);
  if (closeDay.recordset.length !== 1) throw shiftCloseError('يوم الوردية غير صالح', 409);
  const lockedShift = await new sql.Request(connection).input('shiftId', sql.Int, shiftMoveId).query(`
    SELECT UserID, BranchID, BusinessDayID, Status FROM dbo.TblShiftMove WITH (UPDLOCK,HOLDLOCK,ROWLOCK) WHERE ID=@shiftId
  `);
  const current = lockedShift.recordset[0];
  if (!current) throw shiftCloseError('الوردية غير موجودة',404);
  if(Number(current.UserID)!==closedByUserId||Number(current.BranchID)!==branchId)throw shiftCloseError('غير مصرح — يمكن تقفيل ورديتك في الفرع النشط فقط',403);
  if(Number(current.BusinessDayID)!==exactDayId)throw shiftCloseError('تغيرت ملكية الوردية — حدّث الملخص',409);
  const shiftOpen = current.Status === true || current.Status === 1;
  if (!shiftOpen) {
    throw shiftCloseError('هذه الوردية مغلقة بالفعل', 409);
  }

  const existingRecon = await new sql.Request(connection)
    .input('shiftMoveId', sql.Int, shiftMoveId)
    .query(`
      SELECT TOP 1 ID FROM dbo.TblTreasuryCloseRecon
      WHERE ShiftMoveID = @shiftMoveId
    `);
  if (existingRecon.recordset.length > 0) {
    throw shiftCloseError('تم تقفيل هذه الوردية مسبقاً — لا يمكن إنشاء تسويات جديدة', 409);
  }

  const verified = await verifyCloseReconciliations(connection, {branchId,dayId:exactDayId,dayDate:closeDay.recordset[0].NewDay,shiftMoveId}, reconciliations);
  const reconciliationIds: number[] = [];
  const variances: CloseDayReconRow[] = [];

  for (const recon of verified) {
    if (recon.paymentMethodId == null) {
      throw new Error('طريقة الدفع مطلوبة لكل تسوية');
    }
    const variance = (Math.round(recon.countedAmount * 100) - Math.round(recon.systemAmount * 100)) / 100;
    const status = getVarianceStatus(variance, recon.systemAmount);

    const insertResult = await new sql.Request(connection)
      .input('dayId', sql.Int, exactDayId)
      .input('shiftMoveId', sql.Int, shiftMoveId)
      .input('paymentMethodId', sql.Int, recon.paymentMethodId)
      .input('systemAmount', sql.Decimal(18, 2), recon.systemAmount)
      .input('countedAmount', sql.Decimal(18, 2), recon.countedAmount)
      .input('notes', sql.NVarChar, recon.notes || null)
      .input('closedByUserId', sql.Int, closedByUserId)
      .input('branchId', sql.Int, branchId)
      .query(`
        INSERT INTO [dbo].[TblTreasuryCloseRecon]
          ([NewDay], [ShiftMoveID], [PaymentMethodID], [SystemAmount], [CountedAmount], [Notes], [ClosedByUserID], [BranchID])
        VALUES
          (@dayId, @shiftMoveId, @paymentMethodId, @systemAmount, @countedAmount, @notes, @closedByUserId, @branchId);
        SELECT SCOPE_IDENTITY() AS ID;
      `);

    const reconId = insertResult.recordset[0].ID;
    reconciliationIds.push(reconId);

    const pmResult = await new sql.Request(connection)
      .input('paymentMethodId', sql.Int, recon.paymentMethodId)
      .query(`SELECT PaymentMethod FROM [dbo].[TblPaymentMethods] WHERE PaymentID = @paymentMethodId`);

    const paymentMethodName = pmResult.recordset[0]?.PaymentMethod || '';
    const variancePercentage = recon.systemAmount !== 0
      ? (variance / Math.abs(recon.systemAmount)) * 100
      : 0;

    variances.push({
      id: reconId,
      paymentMethodId: recon.paymentMethodId,
      systemAmount: recon.systemAmount,
      countedAmount: recon.countedAmount,
      variance,
      variancePercentage,
      status,
      paymentMethodName,
      notes: recon.notes || null,
    });
  }

  const at = businessClockNow();

  const closeResult = await new sql.Request(connection)
    .input('id', sql.Int, shiftMoveId)
    .input('branchId', sql.Int, branchId)
    .input('endDate', sql.Date, at)
    .input('endTime', sql.NVarChar(50), formatLegacyEndTime(at))
    .query(`
      UPDATE dbo.TblShiftMove
      SET Status = 0, EndDate = @endDate, EndTime = @endTime
      WHERE ID = @id AND BranchID = @branchId AND Status = 1
    `);

  const rowsAffected = Array.isArray(closeResult.rowsAffected)
    ? closeResult.rowsAffected.reduce((sum, n) => sum + Number(n || 0), 0)
    : Number(closeResult.rowsAffected || 0);
  if (rowsAffected < 1) {
    throw new Error('تعذر إغلاق الوردية');
  }

  return {
    shiftMoveId,
    businessDayId: exactDayId,
    reconciliationIds,
    variances,
    closedByUserId,
  };
}
