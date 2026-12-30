import 'server-only';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';

import { getPool, sql } from '@/lib/db';
import type { Transaction } from 'mssql';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { getMonthDateRange, roundMoney } from '@/lib/reportMonthUtils';
import { getCairoCalendarDate } from '@/lib/businessDate';
import { validateLedgerMonth } from '@/lib/services/employeeLedgerService';

export const EMP_LEDGER_REASON_MONTHLY_SALARY = 'monthly_salary';
export const EMP_LEDGER_REF_TYPE_MONTHLY_SALARY_PREFIX = 'MonthlySalary:';

export type MonthlySalaryRowStatus =
  | 'new'
  | 'alreadyPosted'
  | 'willUpdate'
  | 'skipped'
  | 'error';

export interface MonthlySalaryEmployeeRow {
  empId: number;
  empName: string;
  baseSalary: number;
  payrollMethod: string;
  employmentType: string | null;
  skipReason?: string;
}

export interface MonthlySalaryPreviewRow {
  empId: number;
  empName: string;
  amount: number;
  status: MonthlySalaryRowStatus;
  existingLedgerEntryId: number | null;
  existingAmount: number | null;
  notes: string;
  error?: string;
}

export interface MonthlySalaryPostCounts {
  eligible: number;
  inserted: number;
  updated: number;
  alreadyPosted: number;
  skipped: number;
  errors: number;
}

export interface MonthlySalaryPostResult {
  success: true;
  dryRun: boolean;
  month: string;
  postingDate: string;
  /** Preview/candidate value retained for legacy clients. */
  totalAmount: number;
  /** Actual committed new salary credits (zero for previews and replays). */
  postedAmount: number;
  counts: MonthlySalaryPostCounts;
  rows: MonthlySalaryPreviewRow[];
}

export class EmployeeLedgerMonthlySalaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmployeeLedgerMonthlySalaryError';
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function buildMonthlySalaryRefType(month: string): string {
  return `${EMP_LEDGER_REF_TYPE_MONTHLY_SALARY_PREFIX}${month}`;
}

export function buildMonthlySalaryNote(month: string): string {
  return `استحقاق راتب شهري عن شهر ${month}`;
}

export function resolveMonthlySalaryPostingDate(month: string, postingDate?: string | null): string {
  if (postingDate != null) {
    if (!DATE_RE.test(postingDate) || !Number.isFinite(Date.parse(postingDate)) || new Date(postingDate).toISOString().slice(0,10)!==postingDate) {
      throw new EmployeeLedgerMonthlySalaryError('تاريخ ترحيل الراتب غير صالح');
    }
    if (!postingDate.startsWith(month)) {
      throw new EmployeeLedgerMonthlySalaryError('postingDate يجب أن يكون داخل شهر month');
    }
    return postingDate;
  }
  const [yearStr, monthStr] = month.split('-');
  const { endDate } = getMonthDateRange(parseInt(yearStr, 10), parseInt(monthStr, 10));
  return endDate;
}

export function classifyMonthlySalaryRow(
  amount: number,
  existing: { id: number; amount: number; entryDate: string; notes: string | null } | null,
  postingDate: string,
  notes: string,
): MonthlySalaryRowStatus {
  if (!existing) return 'new';
  const sameAmount = roundMoney(existing.amount) === roundMoney(amount);
  const sameDate = existing.entryDate.slice(0, 10) === postingDate;
  const sameNotes = (existing.notes ?? '') === notes;
  if (sameAmount && sameDate && sameNotes) return 'alreadyPosted';
  return 'willUpdate';
}

function ledgerRequest(
  pool: { request: () => sql.Request },
  transaction?: sql.Transaction,
): sql.Request {
  return transaction ? new sql.Request(transaction) : pool.request();
}

function formatDateValue(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

async function fetchEligibleMonthlyEmployees(
  pool: { request: () => sql.Request },
  branchId: number,
  month: string,
  empId?: number | null,
  transaction?: sql.Transaction,
): Promise<MonthlySalaryEmployeeRow[]> {
  if (!Number.isInteger(branchId) || branchId <= 0) {
    throw new EmployeeLedgerMonthlySalaryError('branchId مطلوب لترحيل الراتب الشهري (Phase 1L)');
  }

  const req = ledgerRequest(pool, transaction).input('BranchID', sql.Int, branchId)
    .input('MonthStart', sql.Date, `${month}-01`);
  if (empId != null && empId > 0) req.input('EmpID', sql.Int, empId);

  // Salary agreements may start mid-month; prorate each covered calendar-day segment.
  // No attendance-day multiplier: monthly salary belongs to the branch agreement.
  const result = await req.query([
    'WITH monthlySegments AS (',
    ' SELECT p.EmpID, p.BranchID,',
    ' CAST(ROUND(CAST(p.MonthlySalary AS decimal(18,4)) *',
    ' (DATEDIFF(day,',
    ' CASE WHEN p.EffectiveFrom > @MonthStart THEN p.EffectiveFrom ELSE @MonthStart END,',
    ' DATEADD(day,1,CASE WHEN p.EffectiveTo IS NOT NULL AND p.EffectiveTo < EOMONTH(@MonthStart)',
    ' THEN p.EffectiveTo ELSE EOMONTH(@MonthStart) END)',
    ' )) / DAY(EOMONTH(@MonthStart)), 2) AS decimal(12,2)) AS Portion',
    ' FROM dbo.TblEmpBranchPayrollPlan p',
    ' WHERE p.BranchID=@BranchID AND p.IsActive=1',
    " AND p.PayType=N'monthly' AND ISNULL(p.MonthlySalary,0)>0",
    ' AND p.EffectiveFrom<=EOMONTH(@MonthStart)',
    ' AND (p.EffectiveTo IS NULL OR p.EffectiveTo>=@MonthStart)',
    '), amounts AS (',
    ' SELECT EmpID, SUM(Portion) AS MonthlyDue FROM monthlySegments GROUP BY EmpID',
    ') SELECT e.EmpID AS empId, e.EmpName AS empName,',
    ' CAST(a.MonthlyDue AS decimal(12,2)) AS baseSalary,',
    " N'monthly' AS payrollMethod, e.EmploymentType AS employmentType",
    ' FROM amounts a INNER JOIN dbo.TblEmp e ON e.EmpID=a.EmpID',
    ' AND e.TenantId IN (SELECT l.TenantId FROM dbo.Location l WHERE l.LegacyBranchId=@BranchID)',
    ' WHERE a.MonthlyDue>0 AND ISNULL(e.isActive,1)=1 AND ISNULL(e.IsPayrollEnabled,1)=1',
    " AND ISNULL(e.EmploymentType,N'full_time')<>N'freelance'",
    empId != null && empId > 0 ? ' AND e.EmpID=@EmpID' : '',
    ' ORDER BY e.EmpName'
  ].join(' '));
  return result.recordset.map((row: Record<string, unknown>) => ({
    empId: Number(row.empId),
    empName: String(row.empName),
    baseSalary: roundMoney(Number(row.baseSalary ?? 0)),
    payrollMethod: String(row.payrollMethod),
    employmentType: row.employmentType != null ? String(row.employmentType) : null,
  }));
}

async function fetchActiveMonthlySalaryEntry(
  pool: { request: () => sql.Request },
  month: string,
  empId: number,
  branchId: number,
  transaction?: sql.Transaction,
): Promise<{ id: number; amount: number; entryDate: string; notes: string | null } | null> {
  const refType = buildMonthlySalaryRefType(month);
  const result = await ledgerRequest(pool, transaction)
    .input('RefType', sql.NVarChar(80), refType)
    .input('RefID', sql.Int, empId)
    .input('BranchID', sql.Int, branchId)
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_MONTHLY_SALARY)
    .query(`
      SELECT TOP 1 ID, Amount, EntryDate, Notes
      FROM dbo.TblEmpLedgerEntry
      WHERE RefType = @RefType
        AND RefID = @RefID
        AND BranchID = @BranchID
        AND EntryReason = @EntryReason
        AND IsVoided = 0
    `);

  if (result.recordset.length === 0) return null;
  const row = result.recordset[0];
  return {
    id: Number(row.ID),
    amount: roundMoney(Number(row.Amount ?? 0)),
    entryDate: formatDateValue(row.EntryDate),
    notes: row.Notes != null ? String(row.Notes) : null,
  };
}

async function upsertMonthlySalaryLedgerEntry(
  pool: { request: () => sql.Request },
  params: {
    month: string;
    empId: number;
    branchId: number;
    amount: number;
    postingDate: string;
    notes: string;
    createdByUserId?: number | null;
  },
  transaction: sql.Transaction,
): Promise<'inserted' | 'updated' | 'alreadyPosted'> {
  const refType = buildMonthlySalaryRefType(params.month);
  const existing = await fetchActiveMonthlySalaryEntry(
    pool,
    params.month,
    params.empId,
    params.branchId,
    transaction,
  );
  const status = classifyMonthlySalaryRow(
    params.amount,
    existing,
    params.postingDate,
    params.notes,
  );

  if (status === 'alreadyPosted') return 'alreadyPosted';

  if (status === 'willUpdate') {
    throw new EmployeeLedgerMonthlySalaryError('تغير قيد المرتب بعد المعاينة؛ أعد المعاينة قبل الترحيل');
  }

  await ledgerRequest(pool, transaction)
    .input('BranchID', sql.Int, params.branchId)
    .input('EmpID', sql.Int, params.empId)
    .input('EntryDate', sql.Date, params.postingDate)
    .input('EntryReason', sql.NVarChar(40), EMP_LEDGER_REASON_MONTHLY_SALARY)
    .input('Amount', sql.Decimal(12, 2), params.amount)
    .input('PayrollMonth', sql.NVarChar(7), params.month)
    .input('Notes', sql.NVarChar(500), params.notes)
    .input('RefType', sql.NVarChar(80), refType)
    .input('RefID', sql.Int, params.empId)
    .input('CreatedByUserID', sql.Int, params.createdByUserId ?? null)
    .query(`
      INSERT INTO dbo.TblEmpLedgerEntry (
        BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount,
        PayrollMonth, RefType, RefID, CashMoveID, AttendanceID,
        Notes, IsVoided, CreatedByUserID, CreatedAt
      )
      VALUES (
        @BranchID, @EmpID, @EntryDate, N'credit', @EntryReason, @Amount,
        @PayrollMonth, @RefType, @RefID, NULL, NULL,
        @Notes, 0, @CreatedByUserID, SYSDATETIME()
      )
    `);

  return 'inserted';
}


/** Use the existing month-close registry, wherever installed, in the same transaction as posting. */
async function assertSalaryMonthOpen(transaction: Transaction, branchId: number, month: string) {
  const status=await new sql.Request(transaction)
    .input('yy',sql.Int,Number(month.slice(0,4))).input('mm',sql.Int,Number(month.slice(5)))
    .input('scopeBranch',sql.Int,branchId).query(`
      DECLARE @locked bit=0;
      IF OBJECT_ID(N'dbo.TblPayrollMonth',N'U') IS NOT NULL
      BEGIN
        DECLARE @statement nvarchar(max)=N'SELECT @locked=CASE WHEN EXISTS(
          SELECT 1 FROM dbo.TblPayrollMonth WITH (UPDLOCK,HOLDLOCK)
          WHERE [Year]=@yy AND [Month]=@mm AND ISNULL([Status],N'''')<>N''open''';
        IF COL_LENGTH(N'dbo.TblPayrollMonth',N'BranchID') IS NOT NULL
          SET @statement+=N' AND BranchID=@scopeBranch';
        IF COL_LENGTH(N'dbo.TblPayrollMonth',N'TenantId') IS NOT NULL
          SET @statement+=N' AND TenantId IN(SELECT TenantId FROM dbo.Location WHERE LegacyBranchId=@scopeBranch)';
        SET @statement+=N') THEN 1 ELSE 0 END';
        EXEC sys.sp_executesql @statement,N'@yy int,@mm int,@scopeBranch int,@locked bit OUTPUT',
          @yy,@mm,@scopeBranch,@locked OUTPUT;
      END;
      SELECT @locked AS Locked;
    `);
  if (status.recordset[0]?.Locked) throw new EmployeeLedgerMonthlySalaryError('شهر المرتبات مقفول؛ لا يمكن تسجيل استحقاق جديد');
}

export async function postMonthlySalaryEntitlements(params: {
  month: string;
  branchId: number;
  postingDate?: string | null;
  empId?: number | null;
  dryRun?: boolean;
  createdByUserId?: number | null;
  unifiedSourceTenantId?:string;
}): Promise<MonthlySalaryPostResult> {
  if (!isEmployeeLedgerDualWriteEnabled()) {
    throw new EmployeeLedgerMonthlySalaryError(
      'ترحيل الرواتب الشهرية يتطلب تفعيل EMP_LEDGER_DUAL_WRITE_ENABLED=true',
    );
  }

  const monthError = validateLedgerMonth(params.month);
  if (monthError) {
    throw new EmployeeLedgerMonthlySalaryError(monthError);
  }

  const postingDate = resolveMonthlySalaryPostingDate(params.month, params.postingDate);
  const dryRun = params.dryRun !== false;
  if (params.empId != null && (!Number.isSafeInteger(params.empId) || params.empId <= 0 || params.empId > 2147483647)) {
    throw new EmployeeLedgerMonthlySalaryError('معرف الموظف غير صالح');
  }
  if (!dryRun && params.month > getCairoCalendarDate().slice(0,7)) {
    throw new EmployeeLedgerMonthlySalaryError('لا يمكن ترحيل راتب شهر مستقبلي');
  }
  const pool = await getPool();
  const branchId = params.branchId;

  const employees = await fetchEligibleMonthlyEmployees(pool, branchId, params.month, params.empId);
  const rows: MonthlySalaryPreviewRow[] = [];
  const counts: MonthlySalaryPostCounts = {
    eligible: 0,
    inserted: 0,
    updated: 0,
    alreadyPosted: 0,
    skipped: 0,
    errors: 0,
  };

  let totalAmount = 0;
  let postedAmount = 0;

  for (const emp of employees) {
    counts.eligible++;
    const notes = buildMonthlySalaryNote(params.month);
    const existing = await fetchActiveMonthlySalaryEntry(pool, params.month, emp.empId, branchId);
    const status = classifyMonthlySalaryRow(emp.baseSalary, existing, postingDate, notes);

    const previewRow: MonthlySalaryPreviewRow = {
      empId: emp.empId,
      empName: emp.empName,
      amount: emp.baseSalary,
      status,
      existingLedgerEntryId: existing?.id ?? null,
      existingAmount: existing?.amount ?? null,
      notes,
    };

    if (status === 'new' || status === 'willUpdate') {
      totalAmount += emp.baseSalary;
    }

    rows.push(previewRow);
  }

  if (rows.some((row) => row.status === 'willUpdate')) {
    throw new EmployeeLedgerMonthlySalaryError('يوجد استحقاق راتب مرحّل بقيمة أو تاريخ مختلف؛ راجع الدفتر قبل إعادة الترحيل، لن نعدل التاريخ المالي تلقائيًا');
  }

  if (dryRun) {
    for (const row of rows) {
      if (row.status === 'new') counts.inserted++;
      else if (row.status === 'willUpdate') counts.updated++;
      else if (row.status === 'alreadyPosted') counts.alreadyPosted++;
    }
    return {
      success: true,
      dryRun: true,
      month: params.month,
      postingDate,
      totalAmount: roundMoney(totalAmount),
      postedAmount: 0,
      counts,
      rows,
    };
  }

  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  const captureSources=UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&params.month>='2026-12';
  const sourceScope=(empId:number)=>({tenantId:params.unifiedSourceTenantId!,branchId,employeeId:empId,payrollMonth:params.month});
  try {
    if(captureSources){
      if(!params.unifiedSourceTenantId)throw new EmployeeLedgerMonthlySalaryError('Missing signed tenant for source capture');
      const {lockUnifiedExpenseCreditScope}=await import('@/lib/reports/unifiedEmployeeExpenseCreditDraft');
      for(const emp of [...employees].sort((a,b)=>a.empId-b.empId))await lockUnifiedExpenseCreditScope(transaction,sourceScope(emp.empId));
    }
    await assertSalaryMonthOpen(transaction,branchId,params.month);
    for (const emp of [...employees].sort((a,b)=>a.empId-b.empId)) {
      const notes = buildMonthlySalaryNote(params.month);
      try {
        // Serialize with the correction route (employee -> plans -> ledger).
        const locked = await new sql.Request(transaction).input('emp',sql.Int,emp.empId)
          .input('branch',sql.Int,branchId).query(`
            SELECT e.EmpID FROM dbo.TblEmp e WITH (UPDLOCK,HOLDLOCK)
            WHERE e.EmpID=@emp AND EXISTS (
              SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=@branch AND l.TenantId=e.TenantId
            )
          `);
        if (!locked.recordset.length) throw new EmployeeLedgerMonthlySalaryError('الموظف خارج نطاق الفرع');
        const fresh = await fetchEligibleMonthlyEmployees(pool,branchId,params.month,emp.empId,transaction);
        if (fresh.length !== 1 || roundMoney(fresh[0].baseSalary) !== roundMoney(emp.baseSalary)) {
          throw new EmployeeLedgerMonthlySalaryError('تغير استحقاق المرتب بعد المعاينة؛ أعد المعاينة قبل الترحيل');
        }
        const outcome = await upsertMonthlySalaryLedgerEntry(
          pool,
          {
            month: params.month,
            empId: emp.empId,
            branchId,
            amount: emp.baseSalary,
            postingDate,
            notes,
            createdByUserId: params.createdByUserId,
          },
          transaction,
        );

        if(captureSources&&outcome==='inserted'){
          const {captureNewMonthlySalarySource}=await import('@/lib/reports/unifiedEmployeeExpenseCreditDraft');
          await captureNewMonthlySalarySource(transaction,sourceScope(emp.empId),{amount:emp.baseSalary,postingDate,actorUserId:params.createdByUserId});
        }
        const row = rows.find((r) => r.empId === emp.empId);
        if (row) {
          if (outcome === 'inserted') {
            row.status = 'new';
            counts.inserted++;
            postedAmount += emp.baseSalary;
          } else if (outcome === 'updated') {
            row.status = 'willUpdate';
            counts.updated++;
          } else {
            row.status = 'alreadyPosted';
            counts.alreadyPosted++;
          }
        }
      } catch (err: unknown) {
        if(captureSources)throw err;
        counts.errors++;
        const row = rows.find((r) => r.empId === emp.empId);
        if (row) {
          row.status = 'error';
          row.error = err instanceof Error ? err.message : 'Unknown error';
        }
      }
    }

    await transaction.commit();
  } catch (err) {
    await transaction.rollback();
    throw err;
  }

  return {
    success: true,
    dryRun: false,
    month: params.month,
    postingDate,
    totalAmount: roundMoney(totalAmount),
    postedAmount: roundMoney(postedAmount),
    counts,
    rows,
  };
}
