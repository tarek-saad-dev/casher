import 'server-only';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';
import {resolveLegacyBranchTenantId} from '@/platform/masterData/tenantScope';

import { getPool, sql } from '@/lib/db';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { assertEmpBranchWorkDayMutable } from '@/lib/hr/empBranchWorkDayClose.service';
import { isLegacyPostToCashDisabled } from '@/lib/payroll/legacyPostToCashFlags';

export const EMP_LEDGER_REF_TYPE_DAILY_PAYROLL = 'TblEmpDailyPayroll';
export const EMP_LEDGER_REF_TYPE_CASH_MOVE = 'TblCashMove';
export const EMP_LEDGER_REASON_HOURLY_WAGE = 'hourly_wage';
export const EMP_LEDGER_REASON_ADVANCE = 'advance';
export const EMP_LEDGER_REASON_EMPLOYEE_FUNDING = 'employee_funding';

export interface PayrollRowForLedger {
  payrollId: number;
  empId: number;
  branchId: number;
  workDate: string;
  attendanceId: number | null;
  dailyWage: number;
}

export interface HourlyWageLedgerSyncResult {
  inserted: number;
  updated: number;
  voided: number;
  skipped: number;
}

export interface AdvanceEmployeeMapping {
  empId: number;
  empName: string | null;
}

export type AdvanceEmployeeResolution =
  | { kind: 'not_advance' }
  | ({ kind: 'resolved' } & AdvanceEmployeeMapping)
  | { kind: 'unresolved' };

export type AdvanceLedgerUpsertOutcome = 'inserted' | 'updated' | 'removed';

export type RevenueEmployeeMapping = AdvanceEmployeeMapping;

export type RevenueEmployeeResolution =
  | { kind: 'not_revenue' }
  | ({ kind: 'resolved' } & RevenueEmployeeMapping)
  | { kind: 'unresolved' };

export function isMissingLedgerTableError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes('tblempledgerentry') && (
    lower.includes('invalid object name') ||
    lower.includes('does not exist')
  );
}

export function payrollMonthFromWorkDate(workDate: string): string {
  return workDate.slice(0, 7);
}

export function buildHourlyWageLedgerNote(workDate: string): string {
  return `استحقاق يومية/ساعات بتاريخ ${workDate}`;
}

export function buildAdvanceLedgerNote(): string {
  return 'سلفة موظف من الخزنة';
}

/** Ledger note prefix for صرف مستحقات recorded as a final monthly advance. */
export const FINAL_ADVANCE_SETTLEMENT_NOTE_PREFIX = 'سلفة أخيرة للشهر';

export function isFinalAdvanceSettlementLedgerNote(notes: string | null | undefined): boolean {
  return String(notes ?? '').trimStart().startsWith(FINAL_ADVANCE_SETTLEMENT_NOTE_PREFIX);
}

export async function resolveAdvanceEmployeeFromExpINID(
  pool: { request: () => sql.Request },
  expINID: number,
  transaction?: sql.Transaction,
): Promise<AdvanceEmployeeResolution> {
  const req = transaction ? new sql.Request(transaction) : pool.request();
  const result = await req
    .input('ExpINID', sql.Int, expINID)
    .query(`
      SELECT TOP 1 m.EmpID AS mapEmpId, e.EmpID AS resolvedEmpId, e.EmpName AS empName
      FROM dbo.TblExpCatEmpMap m
      INNER JOIN dbo.TblExpINCat c ON c.ExpINID = m.ExpINID AND c.ExpINType = N'مصروفات'
      LEFT JOIN dbo.TblEmp e ON e.EmpID = m.EmpID AND e.TenantId = c.TenantId
      WHERE m.ExpINID = @ExpINID
        AND m.TxnKind = N'advance'
        AND m.IsActive = 1
      ORDER BY m.ID DESC
    `);

  if (result.recordset.length === 0) {
    return { kind: 'not_advance' };
  }

  const row = result.recordset[0];
  if (row.resolvedEmpId == null) {
    return { kind: 'unresolved' };
  }

  return {
    kind: 'resolved',
    empId: Number(row.resolvedEmpId),
    empName: row.empName != null ? String(row.empName) : null,
  };
}

export async function resolveRevenueEmployeeFromExpINID(
  pool: { request: () => sql.Request },
  expINID: number,
  transaction?: sql.Transaction,
): Promise<RevenueEmployeeResolution> {
  const req = transaction ? new sql.Request(transaction) : pool.request();
  const result = await req
    .input('ExpINID', sql.Int, expINID)
    .query(`
      SELECT TOP 1 m.EmpID AS mapEmpId, e.EmpID AS resolvedEmpId, e.EmpName AS empName
      FROM dbo.TblExpCatEmpMap m
      INNER JOIN dbo.TblExpINCat c ON c.ExpINID = m.ExpINID AND c.ExpINType = N'ايرادات'
      LEFT JOIN dbo.TblEmp e ON e.EmpID = m.EmpID AND e.TenantId = c.TenantId
      WHERE m.ExpINID = @ExpINID
        AND m.TxnKind = N'revenue'
        AND m.IsActive = 1
      ORDER BY m.ID DESC
    `);

  if (result.recordset.length === 0) {
    return { kind: 'not_revenue' };
  }

  const row = result.recordset[0];
  if (row.resolvedEmpId == null) {
    return { kind: 'unresolved' };
  }

  return {
    kind: 'resolved',
    empId: Number(row.resolvedEmpId),
    empName: row.empName != null ? String(row.empName) : null,
  };
}

function ledgerRequest(
  pool: { request: () => sql.Request },
  transaction?: sql.Transaction,
): sql.Request {
  return transaction ? new sql.Request(transaction) : pool.request();
}

export async function upsertAdvanceLedgerEntry(
  pool: { request: () => sql.Request },
  params: {
    empId: number;
    cashMoveId: number;
    entryDate: string;
    amount: number;
    createdByUserId?: number | null;
  },
  transaction?: sql.Transaction,
): Promise<AdvanceLedgerUpsertOutcome> {
  if (params.amount <= 0) {
    throw new EmployeeLedgerDualWriteError('مبلغ السلفة يجب أن يكون أكبر من صفر لتسجيل دفتر الموظف');
  }

  const payrollMonth = payrollMonthFromWorkDate(params.entryDate);
  const notes = buildAdvanceLedgerNote();
  // Ordinary expense edits re-sync this cash move. A صرف مستحقات row must keep
  // the selected payroll month and «سلفة أخيرة للشهر …» note; rewriting them
  // from the cash date reopens that month and allows a second cash-out.
  const settlementNoteLike = `${FINAL_ADVANCE_SETTLEMENT_NOTE_PREFIX}%`;

  const updateResult = await ledgerRequest(pool, transaction)
    .input('EmpID', sql.Int, params.empId)
    .input('EntryDate', sql.Date, params.entryDate)
    .input('Amount', sql.Decimal(12, 2), params.amount)
    .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
    .input('CashMoveID', sql.Int, params.cashMoveId)
    .input('Notes', sql.NVarChar(500), notes)
    .input('CreatedByUserID', sql.Int, params.createdByUserId ?? null)
    .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_CASH_MOVE)
    .input('RefID', sql.Int, params.cashMoveId)
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_ADVANCE)
    .input('SettlementNoteLike', sql.NVarChar(80), settlementNoteLike)
    .query(`
      UPDATE dbo.TblEmpLedgerEntry
      SET
        EmpID           = @EmpID,
        EntryDate       = @EntryDate,
        Amount          = @Amount,
        PayrollMonth    = CASE
                            WHEN LTRIM(ISNULL(Notes, N'')) LIKE @SettlementNoteLike THEN PayrollMonth
                            ELSE @PayrollMonth
                          END,
        CashMoveID      = @CashMoveID,
        Notes           = CASE
                            WHEN LTRIM(ISNULL(Notes, N'')) LIKE @SettlementNoteLike THEN Notes
                            ELSE @Notes
                          END,
        CreatedByUserID = COALESCE(@CreatedByUserID, CreatedByUserID),
        UpdatedAt       = SYSDATETIME()
      WHERE RefType = @RefType
        AND RefID = @RefID
        AND EntryReason = @EntryReason
        AND IsVoided = 0
    `);

  if (updateResult.rowsAffected[0] > 0) {
    return 'updated';
  }

  // Branch ownership must match the cash move that paid the advance.
  const branchRow = await ledgerRequest(pool, transaction)
    .input('CashMoveID', sql.Int, params.cashMoveId)
    .query(`
      SELECT BranchID FROM dbo.TblCashMove WHERE ID = @CashMoveID
    `);
  const branchId = Number(branchRow.recordset[0]?.BranchID);
  if (!Number.isFinite(branchId) || branchId <= 0) {
    throw new EmployeeLedgerDualWriteError(
      'تعذر تحديد فرع حركة الخزنة لتسجيل سلفة دفتر الموظف',
    );
  }

  await ledgerRequest(pool, transaction)
    .input('EmpID', sql.Int, params.empId)
    .input('BranchID', sql.Int, branchId)
    .input('EntryDate', sql.Date, params.entryDate)
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_ADVANCE)
    .input('Amount', sql.Decimal(12, 2), params.amount)
    .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
    .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_CASH_MOVE)
    .input('RefID', sql.Int, params.cashMoveId)
    .input('CashMoveID', sql.Int, params.cashMoveId)
    .input('Notes', sql.NVarChar(500), notes)
    .input('CreatedByUserID', sql.Int, params.createdByUserId ?? null)
    .query(`
      INSERT INTO dbo.TblEmpLedgerEntry (
        BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount,
        PayrollMonth, RefType, RefID, CashMoveID, AttendanceID,
        Notes, IsVoided, CreatedByUserID, CreatedAt
      )
      VALUES (
        @BranchID, @EmpID, @EntryDate, N'debit', @EntryReason, @Amount,
        @PayrollMonth, @RefType, @RefID, @CashMoveID, NULL,
        @Notes, 0, @CreatedByUserID, SYSDATETIME()
      )
    `);

  return 'inserted';
}

/**
 * Remove advance ledger row linked to a CashMove (e.g. expense category left advance map).
 */
export async function deleteAdvanceLedgerForCashMove(
  pool: { request: () => sql.Request },
  cashMoveId: number,
  transaction?: sql.Transaction,
): Promise<boolean> {
  const result = await ledgerRequest(pool, transaction)
    .input('CashMoveID', sql.Int, cashMoveId)
    .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_CASH_MOVE)
    .input('RefID', sql.Int, cashMoveId)
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_ADVANCE)
    .query(`
      DELETE FROM dbo.TblEmpLedgerEntry
      WHERE (
          CashMoveID = @CashMoveID
          OR (RefType = @RefType AND RefID = @RefID)
        )
        AND EntryReason = @EntryReason
    `);
  return Number(result.rowsAffected[0] ?? 0) > 0;
}

/**
 * When dual-write is enabled: if ExpINID is an advance category, upsert ledger debit.
 * If category is not advance-mapped, delete any prior advance ledger row for this cash move
 * (so expense edits that leave "سلف الموظفين" stay consistent with دفتر الموظفين).
 */
export async function maybeSyncAdvanceLedgerForExpenseCashMove(
  pool: { request: () => sql.Request },
  transaction: sql.Transaction,
  params: {
    cashMoveId: number;
    expINID: number;
    entryDate: string;
    amount: number;
    createdByUserId?: number | null;
  },
): Promise<{ ledgerDualWrite: boolean; outcome?: AdvanceLedgerUpsertOutcome }> {
  if (!isEmployeeLedgerDualWriteEnabled()) {
    return { ledgerDualWrite: false };
  }

  const resolution = await resolveAdvanceEmployeeFromExpINID(pool, params.expINID, transaction);
  if (resolution.kind === 'not_advance') {
    try {
      const removed = await deleteAdvanceLedgerForCashMove(pool, params.cashMoveId, transaction);
      return removed
        ? { ledgerDualWrite: true, outcome: 'removed' }
        : { ledgerDualWrite: false };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isMissingLedgerTableError(message)) {
        throw new EmployeeLedgerDualWriteError(
          'جدول دفتر الموظفين غير موجود — شغّل db/migrations/create-tbl-emp-ledger-entry.sql ثم أعد المحاولة',
        );
      }
      throw new EmployeeLedgerDualWriteError(
        `فشل حذف قيد سلفة دفتر الموظف: ${message}`,
      );
    }
  }
  if (resolution.kind === 'unresolved') {
    throw new EmployeeLedgerDualWriteError('تعذر ربط تصنيف السلفة بموظف لتسجيل دفتر الموظف');
  }

  try {
    const outcome = await upsertAdvanceLedgerEntry(pool, {
      empId: resolution.empId,
      cashMoveId: params.cashMoveId,
      entryDate: params.entryDate,
      amount: params.amount,
      createdByUserId: params.createdByUserId,
    }, transaction);
    return { ledgerDualWrite: true, outcome };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isMissingLedgerTableError(message)) {
      throw new EmployeeLedgerDualWriteError(
        'جدول دفتر الموظفين غير موجود — شغّل db/migrations/create-tbl-emp-ledger-entry.sql ثم أعد المحاولة',
      );
    }
    if (err instanceof EmployeeLedgerDualWriteError) {
      throw err;
    }
    throw new EmployeeLedgerDualWriteError(
      `فشل تسجيل السلفة في دفتر الموظف: ${message}`,
    );
  }
}

/** A disciplinary deduction is not a cash advance. Preserve the paired treasury cash moves,
 * but create a deduction debit in the employee ledger, linked to the source cash move.
 */
export async function syncAdvanceLedgerForDeductionCashMove(
  pool: { request: () => sql.Request },
  transaction: sql.Transaction,
  params: { empId: number; cashMoveId: number; entryDate: string; amount: number; createdByUserId?: number | null; notes?: string },
): Promise<{ ledgerDualWrite: boolean; outcome?: AdvanceLedgerUpsertOutcome }> {
  if (!isEmployeeLedgerDualWriteEnabled()) return { ledgerDualWrite: false };
  if (!params.empId || params.empId <= 0 || !Number.isFinite(params.amount) || params.amount <= 0) {
    throw new EmployeeLedgerDualWriteError('بيانات خصم الموظف غير صالحة');
  }
  try {
    const month = payrollMonthFromWorkDate(params.entryDate);
    const result = await new sql.Request(transaction)
      .input('EmpID', sql.Int, params.empId)
      .input('CashMoveID', sql.Int, params.cashMoveId)
      .input('EntryDate', sql.Date, params.entryDate)
      .input('Amount', sql.Decimal(12,2), params.amount)
      .input('Month', sql.NVarChar(7), month)
      .input('Notes', sql.NVarChar(500), (params.notes || 'خصم إداري من مستحقات الموظف').slice(0,500))
      .input('CreatedBy', sql.Int, params.createdByUserId ?? null)
      .query(`
        INSERT INTO dbo.TblEmpLedgerEntry
          (BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount,
           PayrollMonth, RefType, RefID, CashMoveID, Notes, IsVoided, CreatedByUserID, CreatedAt)
        SELECT cm.BranchID, @EmpID, @EntryDate, N'debit', N'deduction', @Amount,
               @Month, N'TblCashMove', @CashMoveID, @CashMoveID, @Notes, 0, @CreatedBy, SYSDATETIME()
        FROM dbo.TblCashMove cm
        WHERE cm.ID=@CashMoveID
          AND NOT EXISTS (
            SELECT 1 FROM dbo.TblEmpLedgerEntry l WITH (UPDLOCK,HOLDLOCK)
            WHERE l.RefType=N'TblCashMove' AND l.RefID=@CashMoveID AND l.IsVoided=0
          )
      `);
    if(result.rowsAffected[0] !== 1) throw new Error('خصم مسجل بالفعل أو حركة الخزنة غير موجودة');
    return { ledgerDualWrite: true, outcome: 'inserted' };
  } catch (err) {
    throw new EmployeeLedgerDualWriteError(
      `فشل تسجيل الخصم منفصلاً عن السلفة: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export function formatLedgerEntryDate(value: unknown): string {
  return formatDateValue(value);
}

export async function fetchGeneratedPayrollRowsForLedger(
  pool: { request: () => sql.Request },
  workDate: string,
  transaction?: sql.Transaction,
  branchId?: number,
): Promise<PayrollRowForLedger[]> {
  const req = transaction ? new sql.Request(transaction) : pool.request();
  req.input('WorkDate', sql.Date, workDate);
  if (branchId != null) req.input('BranchID', sql.Int, branchId);
  const result = await req.query(`
      SELECT
        p.ID          AS payrollId,
        p.EmpID       AS empId,
        p.BranchID    AS branchId,
        p.WorkDate    AS workDate,
        p.AttendanceID AS attendanceId,
        p.DailyWage   AS dailyWage
      FROM dbo.TblEmpDailyPayroll p
      WHERE p.WorkDate = @WorkDate
        AND p.Status = N'Generated'
        AND p.SupersededByPayrollRevisionID IS NULL
        ${branchId != null ? 'AND p.BranchID = @BranchID' : ''}
    `);

  return result.recordset.map((row: Record<string, unknown>) => ({
    payrollId: Number(row.payrollId),
    empId: Number(row.empId),
    branchId: Number(row.branchId),
    workDate: formatDateValue(row.workDate),
    attendanceId: row.attendanceId != null ? Number(row.attendanceId) : null,
    dailyWage: Number(row.dailyWage ?? 0),
  }));
}

function formatDateValue(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}

async function upsertHourlyWageLedgerEntryCore(
  pool: { request: () => sql.Request },
  row: PayrollRowForLedger,
  transaction?: sql.Transaction,
): Promise<'inserted' | 'updated' | 'voided' | 'skipped'> {
  const payrollMonth = payrollMonthFromWorkDate(row.workDate);
  const notes = buildHourlyWageLedgerNote(row.workDate);

  if (row.dailyWage <= 0) {
    const voidResult = await ledgerRequest(pool, transaction)
      .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_DAILY_PAYROLL)
      .input('RefID', sql.Int, row.payrollId)
      .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_HOURLY_WAGE)
      .query(`
        UPDATE dbo.TblEmpLedgerEntry
        SET
          IsVoided   = 1,
          VoidReason = N'أجر يومي صفر بعد إعادة التوليد',
          UpdatedAt  = SYSDATETIME()
        WHERE RefType = @RefType
          AND RefID = @RefID
          AND EntryReason = @EntryReason
          AND IsVoided = 0
      `);
    return voidResult.rowsAffected[0] > 0 ? 'voided' : 'skipped';
  }

  const updateResult = await ledgerRequest(pool, transaction)
    .input('EmpID', sql.Int, row.empId)
    .input('EntryDate', sql.Date, row.workDate)
    .input('Amount', sql.Decimal(12, 2), row.dailyWage)
    .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
    .input('AttendanceID', sql.Int, row.attendanceId)
    .input('Notes', sql.NVarChar(500), notes)
    .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_DAILY_PAYROLL)
    .input('RefID', sql.Int, row.payrollId)
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_HOURLY_WAGE)
    .query(`
      UPDATE dbo.TblEmpLedgerEntry
      SET
        EmpID        = @EmpID,
        EntryDate    = @EntryDate,
        Amount       = @Amount,
        PayrollMonth = @PayrollMonth,
        AttendanceID = @AttendanceID,
        Notes        = @Notes,
        UpdatedAt    = SYSDATETIME()
      WHERE RefType = @RefType
        AND RefID = @RefID
        AND EntryReason = @EntryReason
        AND IsVoided = 0
    `);

  if (updateResult.rowsAffected[0] > 0) {
    return 'updated';
  }

  await ledgerRequest(pool, transaction)
    .input('EmpID', sql.Int, row.empId)
    .input('BranchID', sql.Int, row.branchId)
    .input('EntryDate', sql.Date, row.workDate)
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_HOURLY_WAGE)
    .input('Amount', sql.Decimal(12, 2), row.dailyWage)
    .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
    .input('AttendanceID', sql.Int, row.attendanceId)
    .input('Notes', sql.NVarChar(500), notes)
    .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_DAILY_PAYROLL)
    .input('RefID', sql.Int, row.payrollId)
    .query(`
      INSERT INTO dbo.TblEmpLedgerEntry (
        BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount,
        PayrollMonth, RefType, RefID, CashMoveID, AttendanceID,
        Notes, IsVoided, CreatedAt
      )
      VALUES (
        @BranchID, @EmpID, @EntryDate, N'credit', @EntryReason, @Amount,
        @PayrollMonth, @RefType, @RefID, NULL, @AttendanceID,
        @Notes, 0, SYSDATETIME()
      )
    `);

  return 'inserted';
}


/** Draft source evidence must share the real payroll credit transaction.
 * Legacy callers without TX must be coordinated before future activation. */
export async function upsertHourlyWageLedgerEntry(
 pool:{request:()=>sql.Request},row:PayrollRowForLedger,transaction?:sql.Transaction,
):Promise<'inserted'|'updated'|'voided'|'skipped'>{
 if(!UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE||row.workDate.slice(0,7)<'2026-12')return upsertHourlyWageLedgerEntryCore(pool,row,transaction);
 if(!transaction)throw new EmployeeLedgerDualWriteError('يلزم تسجيل مصدر اليومية داخل نفس معاملة اليومية');
 const tenantId=await resolveLegacyBranchTenantId(row.branchId,transaction);
 const {executeUnifiedOrdinaryCreditRevisionDraft}=await import('@/lib/reports/unifiedEmployeeOrdinaryCreditSqlDraft');
 const outcome=await executeUnifiedOrdinaryCreditRevisionDraft(transaction,{
  scope:{tenantId,branchId:row.branchId,employeeId:row.empId,payrollMonth:payrollMonthFromWorkDate(row.workDate)},
  kind:'hourly_wage',refId:row.payrollId,workDate:row.workDate,desiredMinor:Math.max(0,Math.round(row.dailyWage*100)),actor:{kind:'payroll-system',userId:null},
  postCanonicalCredit:()=>upsertHourlyWageLedgerEntryCore(pool,row,transaction)});
 return outcome.result;
}

export async function syncHourlyWageLedgerForWorkDate(
  pool: { request: () => sql.Request },
  workDate: string,
  transaction?: sql.Transaction,
  branchId?: number,
): Promise<HourlyWageLedgerSyncResult> {
  if (branchId != null && Number.isFinite(branchId) && branchId > 0) {
    await assertEmpBranchWorkDayMutable(branchId, workDate);
  }

  const rows = await fetchGeneratedPayrollRowsForLedger(
    pool,
    workDate,
    transaction,
    branchId,
  );

  if (branchId == null || !(branchId > 0)) {
    const branchIds = [...new Set(rows.map((r) => r.branchId).filter((id) => id > 0))];
    for (const id of branchIds) {
      await assertEmpBranchWorkDayMutable(id, workDate);
    }
  }

  const result: HourlyWageLedgerSyncResult = {
    inserted: 0,
    updated: 0,
    voided: 0,
    skipped: 0,
  };

  for (const row of rows) {
    const outcome = await upsertHourlyWageLedgerEntry(pool, row, transaction);
    result[outcome]++;
  }

  return result;
}

/** Sync hourly_wage ledger credits for specific employees on a branch day (idempotent upsert). */
export async function syncHourlyWageLedgerForEmployees(
  pool: { request: () => sql.Request },
  workDate: string,
  branchId: number,
  empIds: number[],
): Promise<HourlyWageLedgerSyncResult> {
  const empty: HourlyWageLedgerSyncResult = {
    inserted: 0,
    updated: 0,
    voided: 0,
    skipped: 0,
  };
  if (!empIds.length) return empty;
  if (!Number.isFinite(branchId) || branchId <= 0) return empty;

  await assertEmpBranchWorkDayMutable(branchId, workDate);

  const rows = await fetchGeneratedPayrollRowsForLedger(pool, workDate, undefined, branchId);
  const idSet = new Set(empIds);
  const result: HourlyWageLedgerSyncResult = { ...empty };

  for (const row of rows.filter((r) => idSet.has(r.empId))) {
    const outcome = await upsertHourlyWageLedgerEntry(pool, row);
    result[outcome]++;
  }

  return result;
}

export class EmployeeLedgerDualWriteError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'EmployeeLedgerDualWriteError';
    this.statusCode = statusCode;
  }
}

/**
 * Runs payroll generate + optional ledger dual-write in one transaction when enabled.
 *
 * Fail-closed: when legacy post-to-cash is disabled, dual-write MUST be on —
 * otherwise Generated payroll never appears in دفتر الموظفين.
 */
export async function runDailyPayrollGenerateWithOptionalLedger(
  workDate: string,
  options: { notesPrefix?: string; branchId: number; empIds?: number[] },
): Promise<{
  result: import('@/lib/payroll/dailyPayrollGenerateCore').DailyPayrollGenerateResult;
  ledgerDualWrite: boolean;
  ledgerSync?: HourlyWageLedgerSyncResult;
}> {
  const db = await getPool();
  const dualWrite = isEmployeeLedgerDualWriteEnabled();
  const branchId = Number(options.branchId);
  if (!Number.isFinite(branchId) || branchId <= 0) {
    throw new EmployeeLedgerDualWriteError('branchId مطلوب لتوليد اليومية');
  }
  await assertEmpBranchWorkDayMutable(branchId, workDate);

  if (!dualWrite) {
    if (isLegacyPostToCashDisabled()) {
      throw new EmployeeLedgerDualWriteError(
        'توليد اليوميات يتطلب EMP_LEDGER_DUAL_WRITE_ENABLED=true لأن ترحيل الخزنة القديم متوقف — وإلا لن تظهر الرواتب في دفتر الموظفين',
        503,
      );
    }
    const result = await executeDailyPayrollGenerateOnly(db, workDate, options);
    return { result, ledgerDualWrite: false };
  }

  const transaction = new sql.Transaction(db);
  await transaction.begin();

  let result: import('@/lib/payroll/dailyPayrollGenerateCore').DailyPayrollGenerateResult;
  let ledgerSync: HourlyWageLedgerSyncResult;

  try {
    result = await executeDailyPayrollGenerateOnly(db, workDate, {
      ...options,
      transaction,
    });
    ledgerSync = await syncHourlyWageLedgerForWorkDate(
      db,
      workDate,
      transaction,
      branchId,
    );
    await transaction.commit();
  } catch (err) {
    try {
      await transaction.rollback();
    } catch {
      /* already rolled back */
    }
    if (err instanceof EmployeeLedgerDualWriteError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    if (isMissingLedgerTableError(message)) {
      throw new EmployeeLedgerDualWriteError(
        'جدول دفتر الموظفين غير موجود — شغّل db/migrations/create-tbl-emp-ledger-entry.sql ثم أعد المحاولة',
        503,
      );
    }
    throw err;
  }

  // Safety net: if in-txn sync saw no rows but Generated payroll exists, heal after commit.
  const syncTouched =
    ledgerSync.inserted + ledgerSync.updated + ledgerSync.voided + ledgerSync.skipped;
  if (result.generatedCount > 0 && syncTouched === 0) {
    console.warn(
      `[employee-ledger] dual-write in-txn sync empty workDate=${workDate} branchId=${branchId} generated=${result.generatedCount} — retrying after commit`,
    );
    ledgerSync = await syncHourlyWageLedgerForWorkDate(db, workDate, undefined, branchId);
  }

  return { result, ledgerDualWrite: true, ledgerSync };
}

async function executeDailyPayrollGenerateOnly(
  db: { request: () => sql.Request },
  workDate: string,
  options: {
    notesPrefix?: string;
    transaction?: sql.Transaction;
    branchId: number;
    empIds?: number[];
  },
) {
  const { executeDailyPayrollGenerate } = await import('@/lib/payroll/dailyPayrollGenerateCore');
  try {
    return await executeDailyPayrollGenerate(db, workDate, options);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isMissingLedgerTableError(message)) {
      throw new EmployeeLedgerDualWriteError(
        'جدول دفتر الموظفين غير موجود — شغّل db/migrations/create-tbl-emp-ledger-entry.sql ثم أعد المحاولة',
      );
    }
    throw err;
  }
}
