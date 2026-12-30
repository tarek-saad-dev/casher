import 'server-only';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';

import { getPool, sql, allocateInvID } from '@/lib/db';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { roundMoney } from '@/lib/reportMonthUtils';
import {
  EmployeeLedgerDualWriteError,
  EMP_LEDGER_REF_TYPE_CASH_MOVE,
  isMissingLedgerTableError,
  payrollMonthFromWorkDate,
} from '@/lib/services/employeeLedgerDualWrite';
import { getEmployeeAllTimeBalance, validateLedgerMonth } from '@/lib/services/employeeLedgerService';
import type { EmpLedgerTipResponse } from '@/lib/types/employee-ledger';
import { calculateTipAmount } from '@/lib/pos/tipMath';
import { getCairoInvTimeDotStr } from '@/lib/businessDate';
import { ensureTenantFinanceCategory } from '@/platform/masterData/financeCategories';
import { resolveLegacyBranchTenantId } from '@/platform/masterData/tenantScope';
import { EmployeeCashCommandInputError, EmployeeCashCommandConflict, createEmployeeCashIntent, assertRealEmployeeCashMethod, findEmployeeCashReplay, registerEmployeeCashReceipt } from '@/apps/treasury/public/employeeCashReceiptIdempotency';

export { calculateTipAmount } from '@/lib/pos/tipMath';
export const EMP_LEDGER_REASON_TIP = 'tip';
export const TIP_INCOME_CATEGORY_NAME = 'تبس';
export const TIP_LEDGER_NOTE = 'تبس من فاتورة';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class EmployeeTipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmployeeTipError';
  }
}

function buildCashMoveNotes(employeeName: string, tipAmount: number, invoiceTotal: number, amountPaid: number): string {
  return `تبس — ${employeeName} | فرق ${tipAmount.toFixed(2)} (دفع ${amountPaid.toFixed(2)} − فاتورة ${invoiceTotal.toFixed(2)})`;
}

function buildLedgerNotes(invoiceTotal: number, amountPaid: number): string {
  return `${TIP_LEDGER_NOTE} — دفع ${amountPaid.toFixed(2)} − إجمالي ${invoiceTotal.toFixed(2)}`;
}

export async function ensureTipIncomeCategory(
  transaction: sql.Transaction,
  tenantId: string,
): Promise<number> {
  return ensureTenantFinanceCategory(transaction, tenantId, TIP_INCOME_CATEGORY_NAME, 'ايرادات');
}

async function insertTipLedgerEntry(
  request: sql.Request,
  params: {
    empId: number;
    branchId: number;
    cashMoveId: number;
    entryDate: string;
    amount: number;
    invoiceTotal: number;
    amountPaid: number;
    createdByUserId?: number | null;
  },
): Promise<number> {
  const payrollMonth = payrollMonthFromWorkDate(params.entryDate);

  const insertResult = await request
    .input('BranchID', sql.Int, params.branchId)
    .input('EmpID', sql.Int, params.empId)
    .input('EntryDate', sql.Date, params.entryDate)
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_TIP)
    .input('Amount', sql.Decimal(12, 2), params.amount)
    .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
    .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_CASH_MOVE)
    .input('RefID', sql.Int, params.cashMoveId)
    .input('CashMoveID', sql.Int, params.cashMoveId)
    .input('Notes', sql.NVarChar(500), buildLedgerNotes(params.invoiceTotal, params.amountPaid))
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

export async function executeEmployeeTip(params: {
  /** Signed API tenant, when supplied; never infer permission from a global open shift. */
  expectedTenantId?: string;
  empId: number;
  invoiceTotal: number;
  amountPaid: number;
  paymentMethodId: number;
  date: string;
  createdByUserId?: number | null;
  /** Never trust browser branchId — always resolved from gated session context. */
  branchId: number;
  /** Nullable only for legacy records predating the business-day migration. */
  businessDayId: number | null;
  /** OPEN ShiftSession id for current-day POS tips. */
  shiftMoveId?: number | null;
  idempotencyKey?: string;
}): Promise<EmpLedgerTipResponse> {
  if (!isEmployeeLedgerDualWriteEnabled()) {
    throw new EmployeeTipError(
      'ميزة تبس الموظف تتطلب تفعيل EMP_LEDGER_DUAL_WRITE_ENABLED=true',
    );
  }

  if (!Number.isSafeInteger(params.empId) || params.empId <= 0 || params.empId>2147483647) {
    throw new EmployeeTipError('يجب اختيار الحلاق');
  }
  if (!Number.isSafeInteger(params.paymentMethodId) || params.paymentMethodId <= 0 || params.paymentMethodId>2147483647) {
    throw new EmployeeTipError('يجب اختيار طريقة الدفع');
  }
  if (!DATE_RE.test(params.date)) {
    throw new EmployeeTipError('date يجب أن يكون بصيغة YYYY-MM-DD');
  }
  if (!Number.isFinite(params.invoiceTotal) || params.invoiceTotal < 0 || params.invoiceTotal > 99999999.99 || Math.abs(params.invoiceTotal*100-Math.round(params.invoiceTotal*100))>1e-6) {
    throw new EmployeeTipError('إجمالي الفاتورة غير صالح');
  }
  if (!Number.isFinite(params.amountPaid) || params.amountPaid <= 0 || params.amountPaid > 99999999.99 || Math.abs(params.amountPaid*100-Math.round(params.amountPaid*100))>1e-6) {
    throw new EmployeeTipError('يجب إدخال المبلغ المدفوع بشكل صحيح');
  }

  const invoiceTotal = roundMoney(params.invoiceTotal);
  const amountPaid = roundMoney(params.amountPaid);
  const tipAmount = calculateTipAmount(amountPaid, invoiceTotal);

  if (tipAmount <= 0) {
    throw new EmployeeTipError(
      'المبلغ المدفوع يجب أن يكون أكبر من إجمالي الفاتورة حتى يوجد تبس',
    );
  }

  const payrollMonth = payrollMonthFromWorkDate(params.date);
  const monthError = validateLedgerMonth(payrollMonth);
  if (monthError) {
    throw new EmployeeTipError(monthError);
  }

  const parsedDate = new Date(`${params.date}T12:00:00`);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new EmployeeTipError('تاريخ غير صالح');
  }

  const db = await getPool();
  const tenantId = await resolveLegacyBranchTenantId(params.branchId);
  if(params.expectedTenantId && tenantId!==params.expectedTenantId.toLowerCase()) throw new EmployeeTipError('غير موجود');
  const intent=createEmployeeCashIntent({kind:'employee_tip',tenantId,branchId:params.branchId,businessDayId:params.businessDayId,shiftMoveId:params.shiftMoveId??null,date:params.date,empId:params.empId,methodId:params.paymentMethodId,userId:params.createdByUserId??null,amount:tipAmount,extras:[Math.round(invoiceTotal*100),Math.round(amountPaid*100)],idempotencyKey:params.idempotencyKey});

  const empResult = await db.request()
    .input('empId', sql.Int, params.empId)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .query(`
      SELECT EmpID, EmpName
      FROM dbo.TblEmp
      WHERE EmpID = @empId AND TenantId = @tenantId AND ISNULL(isActive, 1) = 1
    `);
  if (empResult.recordset.length === 0) {
    throw new EmployeeTipError('الموظف غير موجود أو غير نشط');
  }
  const employeeName = String(empResult.recordset[0].EmpName);

  const invTime = getCairoInvTimeDotStr();
  const cashNotes = buildCashMoveNotes(employeeName, tipAmount, invoiceTotal, amountPaid);

  const transaction = new sql.Transaction(db);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

  try {
    const expenseScope=()=>({tenantId,branchId:params.branchId,employeeId:params.empId,payrollMonth:payrollMonthFromWorkDate(params.date)});
    if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&expenseScope().payrollMonth>='2026-12'){
      if(!Number.isSafeInteger(params.businessDayId)||!params.businessDayId||params.businessDayId<=0)throw Error('تسجيل مصدر الموظف يتطلب يوم عمل مثبت');
      
      const {lockUnifiedExpenseCreditScope}=await import('@/lib/reports/unifiedEmployeeExpenseCreditDraft');
      await lockUnifiedExpenseCreditScope(transaction,expenseScope());
    }
    if(!params.businessDayId||!params.shiftMoveId)throw new EmployeeTipError('يجب إثبات يوم العمل والوردية المفتوحة');
    const {lockOperationalWrite}=await import('@/modules/operations/infra/businessDayLock');
    const locked=await lockOperationalWrite(transaction,{branchId:params.branchId,businessDayId:params.businessDayId,shiftSessionId:params.shiftMoveId,requireShift:true});
    if(params.expectedTenantId && (await resolveLegacyBranchTenantId(params.branchId,transaction)!==params.expectedTenantId.toLowerCase() || locked.shift?.userId!==params.createdByUserId)) throw new EmployeeTipError('غير موجود');
    if(locked.day.newDay!==params.date)throw new EmployeeTipError('تاريخ التبس لا يطابق يوم العمل');
    await assertRealEmployeeCashMethod(transaction,intent);
    const replay=await findEmployeeCashReplay(transaction,intent);
    if(replay){
      await transaction.commit();
      return {success:true,cashMoveId:replay.cashMoveId,ledgerEntryId:replay.ledgerEntryId,invID:replay.invID,employeeName,
       invoiceTotal,amountPaid,tipAmount,previousBalance:replay.previousBalance,newBalance:replay.newBalance,ledgerDualWrite:true,idempotentReplay:true};
    }
    const previousBalance = await getEmployeeAllTimeBalance(params.empId, transaction);
    const tipExpINID = await ensureTipIncomeCategory(transaction, tenantId);
    const newInvID = await allocateInvID(transaction, 'TblCashMove', 'ايرادات', 5000);

    const cashReq = new sql.Request(transaction);
    cashReq
      .input('invID', sql.Int, newInvID)
      .input('invType', sql.NVarChar(20), 'ايرادات')
      .input('invDate', sql.Date, params.date)
      .input('invTime', sql.NVarChar(50), invTime)
      .input('ClientID', sql.Int, null)
      .input('ExpINID', sql.Int, tipExpINID)
      .input('GrandTolal', sql.Decimal(10, 2), tipAmount)
      .input('inOut', sql.NVarChar(5), 'in')
      .input('Notes', sql.NVarChar(sql.MAX), cashNotes)
      .input('ShiftMoveID', sql.Int, params.shiftMoveId ?? null)
      .input('PaymentMethodID', sql.Int, params.paymentMethodId)
      .input('EmpID', sql.Int, params.empId)
      .input('BranchID', sql.Int, params.branchId)
      .input('BusinessDayID', sql.Int, params.businessDayId);

    const cashInsert = await cashReq.query(`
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

    const ledgerEntryId = await insertTipLedgerEntry(new sql.Request(transaction), {
      empId: params.empId,
      branchId: params.branchId,
      cashMoveId,
      entryDate: params.date,
      amount: tipAmount,
      invoiceTotal,
      amountPaid,
      createdByUserId: params.createdByUserId,
    });

    const newBalance = roundMoney(previousBalance + tipAmount);
    await registerEmployeeCashReceipt(transaction,intent,cashMoveId,previousBalance);
    if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&expenseScope().payrollMonth>='2026-12'){
      const {captureNewCashCreditSource}=await import('@/lib/reports/unifiedEmployeeExpenseCreditDraft');
      await captureNewCashCreditSource(transaction,expenseScope(),{ledgerEntryId,cashMoveId,kind:'tip',amount:tipAmount,actorUserId:params.createdByUserId});
    }
    await transaction.commit();

    return {
      success: true,
      cashMoveId,
      ledgerEntryId,
      invID: newInvID,
      employeeName,
      invoiceTotal,
      amountPaid,
      tipAmount,
      previousBalance,
      newBalance,
      ledgerDualWrite: true,
    };
  } catch (err) {
    try {
      await transaction.rollback();
    } catch {
      /* already rolled back */
    }

    if (err instanceof EmployeeTipError || err instanceof EmployeeLedgerDualWriteError || err instanceof EmployeeCashCommandInputError || err instanceof EmployeeCashCommandConflict) {
      throw err;
    }

    const message = err instanceof Error ? err.message : String(err);
    if (isMissingLedgerTableError(message)) {
      throw new EmployeeTipError(
        'جدول دفتر الموظفين غير موجود — شغّل ترحيل دفتر الموظفين ثم أعد المحاولة',
      );
    }

    if (/CK_TblEmpLedgerEntry_EntryReason|CHECK constraint/i.test(message)) {
      throw new EmployeeTipError(
        'سبب التبس غير مفعّل في قاعدة البيانات — شغّل db/migrations/add-employee-ledger-tip-reason.sql',
      );
    }

    throw new EmployeeTipError(`فشل تسجيل التبس: ${message}`);
  }
}
