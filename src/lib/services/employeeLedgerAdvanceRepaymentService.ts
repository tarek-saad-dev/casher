import 'server-only';

import { getPool, sql, allocateInvID } from '@/lib/db';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { roundMoney } from '@/lib/reportMonthUtils';
import {
  EmployeeLedgerDualWriteError,
  EMP_LEDGER_REF_TYPE_CASH_MOVE,
  isMissingLedgerTableError,
  payrollMonthFromWorkDate,
} from '@/lib/services/employeeLedgerDualWrite';
import { getEmployeeBranchBalance } from '@/lib/services/employeeLedgerService';
import type { EmpLedgerAdvanceRepaymentResponse } from '@/lib/types/employee-ledger';
import { getCairoInvTimeDotStr } from '@/lib/businessDate';
import { ensureTenantFinanceCategory } from '@/platform/masterData/financeCategories';
import { resolveLegacyBranchTenantId } from '@/platform/masterData/tenantScope';

/** Income category — treasury recovery, not sales (audit maps «رد سلف» → non_revenue_cash_in). */
export const ADVANCE_REPAYMENT_CATEGORY_NAME = 'رد سلفة';
export const EMP_LEDGER_REASON_ADVANCE_REPAYMENT = 'advance_repayment';
export const ADVANCE_REPAYMENT_LEDGER_NOTE = 'رد سلفة موظف للخزنة';
export const ADVANCE_REPAYMENT_IDEMPOTENCY_PREFIX = '[adv-repay-id:';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IDEMPOTENCY_KEY_RE = /^[\w-]{8,80}$/;

export class EmployeeLedgerAdvanceRepaymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmployeeLedgerAdvanceRepaymentError';
  }
}

function buildCashMoveNotes(
  employeeName: string,
  notes?: string | null,
  idempotencyKey?: string | null,
): string {
  const base = `رد سلفة: ${employeeName}`;
  const extra = notes?.trim();
  let text = extra ? `${base} — ${extra}` : base;
  const key = idempotencyKey?.trim();
  if (key && IDEMPOTENCY_KEY_RE.test(key)) {
    text = `${text} ${ADVANCE_REPAYMENT_IDEMPOTENCY_PREFIX}${key}]`;
  }
  return text;
}

function buildLedgerNotes(notes?: string | null): string {
  const extra = notes?.trim();
  return extra ? `${ADVANCE_REPAYMENT_LEDGER_NOTE} — ${extra}` : ADVANCE_REPAYMENT_LEDGER_NOTE;
}

export async function ensureAdvanceRepaymentIncomeCategory(
  transaction: sql.Transaction,
  tenantId: string,
): Promise<number> {
  return ensureTenantFinanceCategory(
    transaction,
    tenantId,
    ADVANCE_REPAYMENT_CATEGORY_NAME,
    'ايرادات',
  );
}

async function findExistingByIdempotencyKey(
  transaction: sql.Transaction,
  params: { empId: number; branchId: number; idempotencyKey: string },
): Promise<{ cashMoveId: number; ledgerEntryId: number; amount: number; date: string; methodId: number; businessDayId: number | null } | null> {
  const marker = `${ADVANCE_REPAYMENT_IDEMPOTENCY_PREFIX}${params.idempotencyKey}]`;
  const result = await new sql.Request(transaction)
    .input('empId', sql.Int, params.empId)
    .input('branchId', sql.Int, params.branchId)
    .input('marker', sql.NVarChar(200), marker)
    .input('entryReason', sql.NVarChar(40), EMP_LEDGER_REASON_ADVANCE_REPAYMENT)
    .query(`
      SELECT TOP (2)
        l.ID AS LedgerEntryID, c.ID AS CashMoveID, CAST(l.Amount AS decimal(12,2)) AS Amount,
        CONVERT(char(10), c.invDate, 23) AS DateText, c.PaymentMethodID, c.BusinessDayID,
        l.IsVoided, c.IsReversed, c.ReversalOfCashMoveId,
        CASE WHEN l.EntryDirection=N'credit' AND l.RefType=N'TblCashMove' AND l.RefID=c.ID
          AND c.inOut=N'in' AND c.invType=N'ايرادات' AND c.GrandTolal=l.Amount AND CONVERT(date,c.invDate)=l.EntryDate
          THEN 1 ELSE 0 END AS ExactLink
      FROM dbo.TblCashMove c WITH (UPDLOCK,HOLDLOCK)
      INNER JOIN dbo.TblEmpLedgerEntry l WITH (UPDLOCK,HOLDLOCK)
        ON l.CashMoveID = c.ID
       AND l.EmpID = c.EmpID
       AND l.BranchID = c.BranchID
      WHERE c.EmpID = @empId
        AND c.BranchID = @branchId
        AND l.EntryReason = @entryReason
        AND CHARINDEX(@marker, c.Notes) > 0
      ORDER BY l.ID DESC
    `);

  if (result.recordset.length === 0) return null;
  const row = result.recordset[0];
  if (result.recordset.length !== 1 || row.IsVoided || row.IsReversed || row.ReversalOfCashMoveId != null || Number(row.ExactLink) !== 1) {
    throw new EmployeeLedgerAdvanceRepaymentError('مفتاح السداد السابق ملغى أو غير قابل للتحقق');
  }
  return {
    cashMoveId: Number(row.CashMoveID),
    ledgerEntryId: Number(row.LedgerEntryID),
    amount: roundMoney(Number(row.Amount)), date: String(row.DateText),
    methodId: Number(row.PaymentMethodID), businessDayId: row.BusinessDayID == null ? null : Number(row.BusinessDayID),
  };
}

export async function insertAdvanceRepaymentLedgerEntry(
  request: sql.Request,
  params: {
    empId: number;
    branchId: number;
    cashMoveId: number;
    entryDate: string;
    amount: number;
    notes?: string | null;
    createdByUserId?: number | null;
  },
): Promise<number> {
  const payrollMonth = payrollMonthFromWorkDate(params.entryDate);

  const insertResult = await request
    .input('BranchID', sql.Int, params.branchId)
    .input('EmpID', sql.Int, params.empId)
    .input('EntryDate', sql.Date, params.entryDate)
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_ADVANCE_REPAYMENT)
    .input('Amount', sql.Decimal(12, 2), params.amount)
    .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
    .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_CASH_MOVE)
    .input('RefID', sql.Int, params.cashMoveId)
    .input('CashMoveID', sql.Int, params.cashMoveId)
    .input('Notes', sql.NVarChar(500), buildLedgerNotes(params.notes))
    .input('CreatedByUserID', sql.Int, params.createdByUserId ?? null)
    .query(`
      INSERT INTO dbo.TblEmpLedgerEntry (
        BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount,
        PayrollMonth, RefType, RefID, CashMoveID, AttendanceID,
        Notes, IsVoided, CreatedByUserID, CreatedAt
      )
      OUTPUT INSERTED.ID
      VALUES (
        @BranchID, @EmpID, @EntryDate, N'credit', @EntryReason, @Amount,
        @PayrollMonth, @RefType, @RefID, @CashMoveID, NULL,
        @Notes, 0, @CreatedByUserID, SYSDATETIME()
      )
    `);

  return Number(insertResult.recordset[0].ID);
}

/**
 * Employee pays back an outstanding advance: Cash IN + ledger credit (advance_repayment).
 * Caps amount at −min(0, branch all-time balance) so prior months / settlements are respected.
 */
export async function executeAdvanceRepayment(params: {
  empId: number;
  amount: number;
  paymentMethodId: number;
  date: string;
  notes?: string | null;
  createdByUserId?: number | null;
  branchId: number;
  businessDayId: number | null;
  idempotencyKey?: string | null;
}): Promise<EmpLedgerAdvanceRepaymentResponse> {
  if (!isEmployeeLedgerDualWriteEnabled()) {
    throw new EmployeeLedgerAdvanceRepaymentError(
      'ميزة رد السلفة تتطلب تفعيل EMP_LEDGER_DUAL_WRITE_ENABLED=true',
    );
  }

  if (!Number.isSafeInteger(params.empId) || params.empId <= 0 || params.empId > 2147483647) {
    throw new EmployeeLedgerAdvanceRepaymentError('يجب اختيار الموظف');
  }
  if (!Number.isFinite(params.amount) || params.amount <= 0 || params.amount > 99999999.99 || Math.abs(params.amount*100-Math.round(params.amount*100)) > 1e-6) {
    throw new EmployeeLedgerAdvanceRepaymentError('يجب إدخال مبلغ صحيح أكبر من صفر');
  }
  if (!Number.isSafeInteger(params.paymentMethodId) || params.paymentMethodId <= 0 || params.paymentMethodId > 2147483647) {
    throw new EmployeeLedgerAdvanceRepaymentError('يجب اختيار طريقة الدفع');
  }
  if (!Number.isSafeInteger(params.branchId) || params.branchId<=0 || params.branchId>2147483647 || !params.businessDayId || !Number.isSafeInteger(params.businessDayId) || params.businessDayId<=0 || params.businessDayId>2147483647) {
    throw new EmployeeLedgerAdvanceRepaymentError('يجب تحديد يوم عمل صالح قبل تسجيل رد السلفة');
  }
  if (!DATE_RE.test(params.date)) {
    throw new EmployeeLedgerAdvanceRepaymentError('date يجب أن يكون بصيغة YYYY-MM-DD');
  }
  if (
    params.idempotencyKey != null &&
    params.idempotencyKey.trim() !== '' &&
    !IDEMPOTENCY_KEY_RE.test(params.idempotencyKey.trim())
  ) {
    throw new EmployeeLedgerAdvanceRepaymentError('مفتاح منع التكرار غير صالح');
  }

  if (params.notes?.toLowerCase().includes(ADVANCE_REPAYMENT_IDEMPOTENCY_PREFIX)) throw new EmployeeLedgerAdvanceRepaymentError('الملاحظات تحتوي على علامة محجوزة للسداد');
  const amount = roundMoney(params.amount);
  const db = await getPool();
  const tenantId = await resolveLegacyBranchTenantId(params.branchId);

  const empResult = await db
    .request()
    .input('empId', sql.Int, params.empId)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .query(`
      SELECT EmpID, EmpName
      FROM dbo.TblEmp
      WHERE EmpID = @empId AND TenantId = @tenantId AND ISNULL(isActive, 1) = 1
    `);
  if (empResult.recordset.length === 0) {
    throw new EmployeeLedgerAdvanceRepaymentError('الموظف غير موجود أو غير نشط');
  }
  const employeeName = String(empResult.recordset[0].EmpName);

  const invTime = getCairoInvTimeDotStr();
  const cashNotes = buildCashMoveNotes(employeeName, params.notes, params.idempotencyKey);

  const transaction = new sql.Transaction(db);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

  try {
    // Ordinary repayment is a real cash receipt, not a historical edit.
    // Serialize with business-day close; an old closed-day correction needs a distinct audited command.
    const { lockOpenBusinessDay } = await import('@/modules/operations/infra/businessDayLock');
    const day=await lockOpenBusinessDay(transaction,{branchId:params.branchId,businessDayId:params.businessDayId});
    if(day.newDay!==params.date)throw new EmployeeLedgerAdvanceRepaymentError('تاريخ السداد لا يطابق يوم العمل المفتوح');
    const pmResult=await new sql.Request(transaction)
      .input('paymentMethodId',sql.Int,params.paymentMethodId)
      .input('tenantId',sql.UniqueIdentifier,tenantId).query(`
       SELECT PaymentID FROM dbo.TblPaymentMethods WITH(UPDLOCK,HOLDLOCK)
       WHERE PaymentID=@paymentMethodId AND TenantId=@tenantId
        AND NOT EXISTS(SELECT 1 FROM dbo.TblSettingValues WITH(UPDLOCK,HOLDLOCK)
          WHERE Name=N'SplitClearingMethodID' AND (TRY_CONVERT(int,Value)=@paymentMethodId OR TRY_CONVERT(int,Value) IS NULL))
      `);
    if(pmResult.recordset.length!==1)throw new EmployeeLedgerAdvanceRepaymentError('طريقة الدفع غير موجودة أو ليست طريقة تحصيل حقيقية');
    const idemKey = params.idempotencyKey?.trim() || null;
    if (idemKey) {
      const existing = await findExistingByIdempotencyKey(transaction, {
        empId: params.empId,
        branchId: params.branchId,
        idempotencyKey: idemKey,
      });
      if (existing) {
        if (existing.amount !== amount || existing.date !== params.date || existing.methodId !== params.paymentMethodId || existing.businessDayId !== params.businessDayId) {
          throw new EmployeeLedgerAdvanceRepaymentError('مفتاح السداد مستخدم بطلب مختلف');
        }
        const bal = await getEmployeeBranchBalance(
          params.empId,
          params.branchId,
          transaction,
        );
        await transaction.commit();
        return {
          success: true,
          cashMoveId: existing.cashMoveId,
          ledgerEntryId: existing.ledgerEntryId,
          employeeName,
          amount: existing.amount,
          previousBalance: roundMoney(bal - existing.amount),
          newBalance: bal,
          outstandingDebtBefore: roundMoney(Math.max(0, -(bal - existing.amount))),
          outstandingDebtAfter: roundMoney(Math.max(0, -bal)),
          ledgerDualWrite: true,
          idempotentReplay: true,
        };
      }
    }

    const previousBalance = await getEmployeeBranchBalance(
      params.empId,
      params.branchId,
      transaction,
    );
    const outstandingDebt = roundMoney(Math.max(0, -previousBalance));
    if (outstandingDebt <= 0) {
      throw new EmployeeLedgerAdvanceRepaymentError(
        'لا توجد مديونية سلفة على هذا الفرع للسداد',
      );
    }
    if (amount > outstandingDebt) {
      throw new EmployeeLedgerAdvanceRepaymentError(
        `المبلغ أكبر من المديونية (${outstandingDebt.toFixed(2)} ج.م)`,
      );
    }

    const expInId = await ensureAdvanceRepaymentIncomeCategory(transaction, tenantId);
    const newInvID = await allocateInvID(transaction, 'TblCashMove', 'ايرادات', 5000);

    const cashInsert = await new sql.Request(transaction)
      .input('invID', sql.Int, newInvID)
      .input('invType', sql.NVarChar(20), 'ايرادات')
      .input('invDate', sql.Date, params.date)
      .input('invTime', sql.NVarChar(50), invTime)
      .input('ClientID', sql.Int, null)
      .input('ExpINID', sql.Int, expInId)
      .input('GrandTolal', sql.Decimal(10, 2), amount)
      .input('inOut', sql.NVarChar(5), 'in')
      .input('Notes', sql.NVarChar(sql.MAX), cashNotes)
      .input('ShiftMoveID', sql.Int, null)
      .input('PaymentMethodID', sql.Int, params.paymentMethodId)
      .input('EmpID', sql.Int, params.empId)
      .input('BranchID', sql.Int, params.branchId)
      .input('BusinessDayID', sql.Int, params.businessDayId)
      .query(`
        INSERT INTO [dbo].[TblCashMove] (
          invID, invType, invDate, invTime, ClientID,
          ExpINID, GrandTolal, inOut, Notes, ShiftMoveID, PaymentMethodID, EmpID,
          BranchID, BusinessDayID
        )
        OUTPUT INSERTED.ID
        VALUES (
          @invID, @invType, @invDate, @invTime, @ClientID,
          @ExpINID, @GrandTolal, @inOut, @Notes, @ShiftMoveID, @PaymentMethodID, @EmpID,
          @BranchID, @BusinessDayID
        )
      `);
    const cashMoveId = Number(cashInsert.recordset[0].ID);

    const ledgerEntryId = await insertAdvanceRepaymentLedgerEntry(
      new sql.Request(transaction),
      {
        empId: params.empId,
        branchId: params.branchId,
        cashMoveId,
        entryDate: params.date,
        amount,
        notes: params.notes,
        createdByUserId: params.createdByUserId,
      },
    );

    const newBalance = roundMoney(previousBalance + amount);

    await transaction.commit();

    return {
      success: true,
      cashMoveId,
      ledgerEntryId,
      employeeName,
      amount,
      previousBalance,
      newBalance,
      outstandingDebtBefore: outstandingDebt,
      outstandingDebtAfter: roundMoney(Math.max(0, -newBalance)),
      ledgerDualWrite: true,
    };
  } catch (err) {
    try {
      await transaction.rollback();
    } catch {
      /* already rolled back */
    }

    if (
      err instanceof EmployeeLedgerAdvanceRepaymentError ||
      err instanceof EmployeeLedgerDualWriteError
    ) {
      throw err;
    }

    const message = err instanceof Error ? err.message : String(err);
    if (isMissingLedgerTableError(message)) {
      throw new EmployeeLedgerAdvanceRepaymentError(
        'جدول دفتر الموظفين غير موجود — شغّل ترحيل الدفتر ثم أعد المحاولة',
      );
    }

    throw new EmployeeLedgerAdvanceRepaymentError(`فشل تسجيل رد السلفة: ${message}`);
  }
}

/**
 * Void an advance repayment: void ledger credit + reverse Cash OUT (same category).
 */
export async function voidAdvanceRepayment(params: {
  ledgerEntryId: number;
  reason: string;
  createdByUserId?: number | null;
  businessDayId: number | null;
  branchId: number;
  date: string;
}): Promise<{ success: true; reverseCashMoveId: number }> {
  if (!isEmployeeLedgerDualWriteEnabled()) {
    throw new EmployeeLedgerAdvanceRepaymentError('ميزة رد السلفة تتطلب تفعيل EMP_LEDGER_DUAL_WRITE_ENABLED=true');
  }
  const reason = params.reason.trim();
  if (!reason) throw new EmployeeLedgerAdvanceRepaymentError('سبب الإلغاء مطلوب');
  if (!Number.isSafeInteger(params.ledgerEntryId) || params.ledgerEntryId<=0 || params.ledgerEntryId>2147483647 || !params.businessDayId || !Number.isSafeInteger(params.businessDayId) || !DATE_RE.test(params.date)) throw new EmployeeLedgerAdvanceRepaymentError('يوم إلغاء رد السلفة غير صالح');
  const db = await getPool();
  const tenantId = await resolveLegacyBranchTenantId(params.branchId);
  const transaction = new sql.Transaction(db);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    // Same OPEN business day only. A later real return requires a separate
    // dated compensating command, never rewriting a closed day by accident.
    const { lockOpenBusinessDay } = await import('@/modules/operations/infra/businessDayLock');
    const day = await lockOpenBusinessDay(transaction, {branchId:params.branchId,businessDayId:params.businessDayId});
    if (day.newDay !== params.date) throw new EmployeeLedgerAdvanceRepaymentError('تاريخ الإلغاء لا يطابق يوم العمل');
    const led = await new sql.Request(transaction)
      .input('id',sql.Int,params.ledgerEntryId)
      .input('branch',sql.Int,params.branchId)
      .input('tenant',sql.UniqueIdentifier,tenantId)
      .input('day',sql.Int,params.businessDayId)
      .input('date',sql.Date,params.date)
      .query(`
        SELECT TOP(2) l.ID,l.EmpID,l.CashMoveID,CAST(l.Amount AS decimal(12,2)) Amount,
          c.PaymentMethodID,c.ExpINID,c.invID,c.ShiftMoveID
        FROM dbo.TblEmpLedgerEntry l WITH (UPDLOCK,HOLDLOCK)
        JOIN dbo.TblCashMove c WITH (UPDLOCK,HOLDLOCK) ON c.ID=l.CashMoveID
        JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
        JOIN dbo.TblExpINCat cat ON cat.ExpINID=c.ExpINID AND cat.TenantId=@tenant
        JOIN dbo.TblPaymentMethods pm ON pm.PaymentID=c.PaymentMethodID AND pm.TenantId=@tenant
          AND NOT EXISTS(SELECT 1 FROM dbo.TblSettingValues WITH(UPDLOCK,HOLDLOCK) WHERE Name=N'SplitClearingMethodID' AND (TRY_CONVERT(int,Value)=c.PaymentMethodID OR TRY_CONVERT(int,Value) IS NULL))
        WHERE l.ID=@id AND l.BranchID=@branch AND l.EntryReason=N'advance_repayment'
        AND l.EntryDirection=N'credit' AND l.IsVoided=0 AND l.RefType=N'TblCashMove'
        AND l.RefID=c.ID AND l.EntryDate=@date AND c.BranchID=@branch AND c.EmpID=l.EmpID
        AND c.invDate=@date AND c.BusinessDayID=@day AND c.ShiftMoveID IS NULL
        AND c.inOut=N'in' AND c.invType=N'ايرادات' AND c.GrandTolal=l.Amount AND l.Amount>0
        AND ISNULL(c.IsReversed,0)=0 AND c.ReversalOfCashMoveId IS NULL
        AND cat.ExpINType=N'ايرادات' AND cat.CatName=N'رد سلفة'
        AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove peer WITH(UPDLOCK,HOLDLOCK) WHERE peer.ReversalOfCashMoveId=c.ID)
        AND (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry peer WITH(UPDLOCK,HOLDLOCK)
          WHERE peer.CashMoveID=c.ID AND peer.IsVoided=0)=1
      `);
    if (led.recordset.length !== 1) throw new EmployeeLedgerAdvanceRepaymentError('لا يمكن إثبات قيد السداد وحركة الخزنة في نفس اليوم المفتوح');
    const row=led.recordset[0];
    const amount=roundMoney(Number(row.Amount)), empId=Number(row.EmpID), cashMoveId=Number(row.CashMoveID);
    const ledgerUpdate=await new sql.Request(transaction).input('id',sql.Int,params.ledgerEntryId)
      .input('reason',sql.NVarChar(400),reason).query(`
        UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1,VoidReason=@reason,UpdatedAt=SYSDATETIME()
        WHERE ID=@id AND IsVoided=0
      `);
    if(ledgerUpdate.rowsAffected[0]!==1) throw new EmployeeLedgerAdvanceRepaymentError('تعذر إلغاء قيد السداد');
    const cashUpdate=await new sql.Request(transaction).input('id',sql.Int,cashMoveId)
      .query('UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=@id AND ISNULL(IsReversed,0)=0 AND ReversalOfCashMoveId IS NULL');
    if(cashUpdate.rowsAffected[0]!==1) throw new EmployeeLedgerAdvanceRepaymentError('تعذر إلغاء حركة السداد');
    const newInvID=await allocateInvID(transaction,'TblCashMove','ايرادات',5000);
    // Canonical treasury reversal: retain both receipt identities, same method
    // and direction, negative amount. Signed drawer nets; live reports ignore both.
    const reversal=await new sql.Request(transaction)
      .input('invID',sql.Int,newInvID).input('date',sql.Date,params.date)
      .input('time',sql.NVarChar(50),getCairoInvTimeDotStr())
      .input('cat',sql.Int,Number(row.ExpINID)).input('amount',sql.Decimal(10,2),-amount)
      .input('notes',sql.NVarChar(sql.MAX),`عكس رد سلفة — إلغاء قيد #${params.ledgerEntryId} / CashMove#${cashMoveId}: ${reason}`)
      .input('method',sql.Int,Number(row.PaymentMethodID)).input('emp',sql.Int,empId)
      .input('branch',sql.Int,params.branchId).input('day',sql.Int,params.businessDayId)
      .input('original',sql.Int,cashMoveId)
      .query(`
        INSERT dbo.TblCashMove(invID,invType,invDate,invTime,ClientID,ExpINID,GrandTolal,inOut,Notes,ShiftMoveID,
           PaymentMethodID,EmpID,BranchID,BusinessDayID,IsReversed,ReversalOfCashMoveId)
        OUTPUT INSERTED.ID
        VALUES(@invID,N'ايرادات',@date,@time,NULL,@cat,@amount,N'in',@notes,NULL,@method,@emp,@branch,@day,0,@original)
      `);
    await transaction.commit();
    return {success:true,reverseCashMoveId:Number(reversal.recordset[0].ID)};
  } catch(err) {
    try {await transaction.rollback();} catch {/* already rolled back */}
    if (err instanceof EmployeeLedgerAdvanceRepaymentError) throw err;
    const message=err instanceof Error?err.message:String(err);
    throw new EmployeeLedgerAdvanceRepaymentError(`فشل إلغاء رد السلفة: ${message}`);
  }
}
