import 'server-only';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';

import { getPool, sql, allocateInvID } from '@/lib/db';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { roundMoney } from '@/lib/reportMonthUtils';
import {
  EmployeeLedgerDualWriteError,
  EMP_LEDGER_REF_TYPE_CASH_MOVE,
  EMP_LEDGER_REASON_EMPLOYEE_FUNDING,
  isMissingLedgerTableError,
  payrollMonthFromWorkDate,
} from '@/lib/services/employeeLedgerDualWrite';
import { getEmployeeAllTimeBalance, validateLedgerMonth } from '@/lib/services/employeeLedgerService';
import type { EmpLedgerFundingResponse } from '@/lib/types/employee-ledger';
import { getCairoInvTimeDotStr } from '@/lib/businessDate';
import { ensureTenantFinanceCategory } from '@/platform/masterData/financeCategories';
import { resolveLegacyBranchTenantId } from '@/platform/masterData/tenantScope';
import { EmployeeCashCommandInputError, EmployeeCashCommandConflict, createEmployeeCashIntent, assertRealEmployeeCashMethod, findEmployeeCashReplay, registerEmployeeCashReceipt } from '@/apps/treasury/public/employeeCashReceiptIdempotency';

export const EMPLOYEE_FUNDING_CATEGORY_NAME = 'تمويل من موظف';
export { EMP_LEDGER_REASON_EMPLOYEE_FUNDING };
export const EMPLOYEE_FUNDING_LEDGER_NOTE = 'تمويل من موظف للمحل';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class EmployeeLedgerFundingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmployeeLedgerFundingError';
  }
}

function buildCashMoveNotes(employeeName: string, notes?: string | null): string {
  const base = `تمويل من موظف: ${employeeName}`;
  const extra = notes?.trim();
  return extra ? `${base} — ${extra}` : base;
}

function buildLedgerNotes(notes?: string | null): string {
  const extra = notes?.trim();
  return extra ? `${EMPLOYEE_FUNDING_LEDGER_NOTE} — ${extra}` : EMPLOYEE_FUNDING_LEDGER_NOTE;
}

export async function ensureEmployeeFundingIncomeCategory(
  transaction: sql.Transaction,
  tenantId: string,
): Promise<number> {
  return ensureTenantFinanceCategory(transaction, tenantId, EMPLOYEE_FUNDING_CATEGORY_NAME, 'ايرادات');
}

export async function insertEmployeeFundingLedgerEntry(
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
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_EMPLOYEE_FUNDING)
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

export async function executeEmployeeFunding(params: {
  empId: number;
  amount: number;
  paymentMethodId: number;
  date: string;
  notes?: string | null;
  createdByUserId?: number | null;
  /** Never trust browser branchId — always resolved from gated session context. */
  branchId: number;
  /** Nullable only for legacy records predating the business-day migration. */
  businessDayId: number | null;
  idempotencyKey?: string;
  expectedTenantId?:string;
}): Promise<EmpLedgerFundingResponse> {
  if (!isEmployeeLedgerDualWriteEnabled()) {
    throw new EmployeeLedgerFundingError(
      'ميزة تمويل الموظف تتطلب تفعيل EMP_LEDGER_DUAL_WRITE_ENABLED=true',
    );
  }

  if (!Number.isSafeInteger(params.empId) || params.empId <= 0 || params.empId>2147483647) {
    throw new EmployeeLedgerFundingError('يجب اختيار الموظف');
  }
  if (!Number.isFinite(params.amount) || params.amount <= 0 || params.amount > 99999999.99 || Math.abs(params.amount*100-Math.round(params.amount*100)) > 1e-6) {
    throw new EmployeeLedgerFundingError('يجب إدخال مبلغ صحيح أكبر من صفر');
  }
  if (!Number.isSafeInteger(params.paymentMethodId) || params.paymentMethodId <= 0 || params.paymentMethodId>2147483647) {
    throw new EmployeeLedgerFundingError('يجب اختيار طريقة الدفع');
  }
  if (!DATE_RE.test(params.date)) {
    throw new EmployeeLedgerFundingError('date يجب أن يكون بصيغة YYYY-MM-DD');
  }

  const payrollMonth = payrollMonthFromWorkDate(params.date);
  const monthError = validateLedgerMonth(payrollMonth);
  if (monthError) {
    throw new EmployeeLedgerFundingError(monthError);
  }

  const parsedDate = new Date(`${params.date}T12:00:00`);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new EmployeeLedgerFundingError('تاريخ غير صالح');
  }

  const amount = roundMoney(params.amount);
  const db = await getPool();
  const tenantId = await resolveLegacyBranchTenantId(params.branchId);
  if(params.expectedTenantId&&tenantId.toLowerCase()!==params.expectedTenantId.toLowerCase())throw new EmployeeLedgerFundingError('غير موجود');
  const intent=createEmployeeCashIntent({kind:'employee_funding',tenantId,branchId:params.branchId,businessDayId:params.businessDayId,shiftMoveId:null,date:params.date,empId:params.empId,methodId:params.paymentMethodId,userId:params.createdByUserId??null,amount,extras:[params.notes?.trim()??null],idempotencyKey:params.idempotencyKey});

  const empResult = await db.request()
    .input('empId', sql.Int, params.empId)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .query(`
      SELECT EmpID, EmpName
      FROM dbo.TblEmp
      WHERE EmpID = @empId AND TenantId = @tenantId AND ISNULL(isActive, 1) = 1
    `);
  if (empResult.recordset.length === 0) {
    throw new EmployeeLedgerFundingError('الموظف غير موجود أو غير نشط');
  }
  const employee = empResult.recordset[0];
  const employeeName = String(employee.EmpName);

  const invTime = getCairoInvTimeDotStr();
  const cashNotes = buildCashMoveNotes(employeeName, params.notes);

  const transaction = new sql.Transaction(db);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);

  try {
    const expenseScope=()=>({tenantId,branchId:params.branchId,employeeId:params.empId,payrollMonth:payrollMonthFromWorkDate(params.date)});
    if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&expenseScope().payrollMonth>='2026-12'){
      if(!Number.isSafeInteger(params.businessDayId)||!params.businessDayId||params.businessDayId<=0)throw Error('تسجيل مصدر الموظف يتطلب يوم عمل مثبت');
      if(params.expectedTenantId&&(await resolveLegacyBranchTenantId(params.branchId,transaction)).toLowerCase()!==params.expectedTenantId.toLowerCase())throw new EmployeeLedgerFundingError('غير موجود');
      const {lockUnifiedExpenseCreditScope}=await import('@/lib/reports/unifiedEmployeeExpenseCreditDraft');
      await lockUnifiedExpenseCreditScope(transaction,expenseScope());
    }
    await assertRealEmployeeCashMethod(transaction,intent);
    const replay=await findEmployeeCashReplay(transaction,intent);
    if(replay){
      await transaction.commit();
      return {success:true,cashMoveId:replay.cashMoveId,ledgerEntryId:replay.ledgerEntryId,employeeName,amount,
        previousBalance:replay.previousBalance,newBalance:replay.newBalance,ledgerDualWrite:true,idempotentReplay:true};
    }
    const previousBalance = await getEmployeeAllTimeBalance(params.empId, transaction);
    const fundingExpINID = await ensureEmployeeFundingIncomeCategory(transaction, tenantId);
    const newInvID = await allocateInvID(transaction, 'TblCashMove', 'ايرادات', 5000);

    const cashReq = new sql.Request(transaction);
    cashReq
      .input('invID', sql.Int, newInvID)
      .input('invType', sql.NVarChar(20), N('ايرادات'))
      .input('invDate', sql.Date, params.date)
      .input('invTime', sql.NVarChar(50), invTime)
      .input('ClientID', sql.Int, null)
      .input('ExpINID', sql.Int, fundingExpINID)
      .input('GrandTolal', sql.Decimal(10, 2), amount)
      .input('inOut', sql.NVarChar(5), N('in'))
      .input('Notes', sql.NVarChar(sql.MAX), cashNotes)
      .input('ShiftMoveID', sql.Int, null)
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

    const ledgerEntryId = await insertEmployeeFundingLedgerEntry(new sql.Request(transaction), {
      empId: params.empId,
      branchId: params.branchId,
      cashMoveId,
      entryDate: params.date,
      amount,
      notes: params.notes,
      createdByUserId: params.createdByUserId,
    });

    const newBalance = roundMoney(previousBalance + amount);
    await registerEmployeeCashReceipt(transaction,intent,cashMoveId,previousBalance);
    if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&expenseScope().payrollMonth>='2026-12'){
      const {captureNewCashCreditSource}=await import('@/lib/reports/unifiedEmployeeExpenseCreditDraft');
      await captureNewCashCreditSource(transaction,expenseScope(),{ledgerEntryId,cashMoveId,kind:'employee_funding',amount:amount,actorUserId:params.createdByUserId});
    }
    await transaction.commit();

    return {
      success: true,
      cashMoveId,
      ledgerEntryId,
      employeeName,
      amount,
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

    if (err instanceof EmployeeLedgerFundingError || err instanceof EmployeeLedgerDualWriteError || err instanceof EmployeeCashCommandInputError || err instanceof EmployeeCashCommandConflict) {
      throw err;
    }

    const message = err instanceof Error ? err.message : String(err);
    if (isMissingLedgerTableError(message)) {
      throw new EmployeeLedgerFundingError(
        'جدول دفتر الموظفين غير موجود — شغّل db/migrations/create-tbl-emp-ledger-entry.sql ثم أعد المحاولة',
      );
    }

    throw new EmployeeLedgerFundingError(`فشل تسجيل تمويل الموظف: ${message}`);
  }
}

function N(value: string): string {
  return value;
}
