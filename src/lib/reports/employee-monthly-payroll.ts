import 'server-only';
import { getPool, sql } from '@/lib/db';
import {
  applyOverrides,
  ensureOverridesTable,
  type ScheduleOverride,
} from '@/lib/scheduleOverrides';
import { dowFromDateStr, type BarberSchedule } from '@/lib/availabilityEngine';
import { calcEarlyLeaveMinutes, calcLateMinutes } from '@/lib/timeUtils';
import {
  generateMonthDates,
  getCairoTodayStr,
  getMonthDateRange,
  normalizeDailyAttendanceStatus,
} from '@/lib/reports/dailyAttendanceStatus';
import {
  getArabicDayName,
  getArabicMonthLabel,
} from '@/lib/reports/reportFormatters';
import { roundMoney } from '@/lib/reportMonthUtils';
import {
  getEffectiveHourlyRate,
  resolvePayrollMethod,
  scheduledHoursFromTimes,
  type PayrollEmployeeRow,
} from '@/lib/payroll/dailyPayrollHrRules';
import { normalizePayrollMethod } from '@/lib/hr/employee-hr-model';
import { computeNetWorkedHours } from '@/lib/hr/attendance-breaks';
import { ensureAttendanceBreakSchema } from '@/lib/hr/attendance-breaks-db';
import { parseMtdTargetSnapshot } from '@/lib/payroll/employee-target/mtd-target-snapshot';
import {
  preferAttendanceRowForDate,
  preferPayrollRowForDate,
} from '@/lib/reports/employeeMonthlyCrossBranchPrefer';
import type {
  BaseWageKind,
  EmployeeMonthlyPayrollDayRow,
  EmployeeMonthlyPayrollReport,
  GetEmployeeMonthlyPayrollParams,
} from '@/lib/reports/employee-monthly-payroll.types';

interface EmployeeRow extends PayrollEmployeeRow {
  JobTitle: string | null;
  isActive: boolean;
  DefaultCheckInTime: string | null;
  DefaultCheckOutTime: string | null;
}

interface WeeklyScheduleRow {
  DayOfWeek: number;
  IsWorkingDay: boolean;
  StartTime: string | null;
  EndTime: string | null;
}

interface AttendanceRow {
  WorkDate: string;
  BranchID: number | null;
  AttendanceID: number | null;
  ScheduledStartTime: string | null;
  ScheduledEndTime: string | null;
  CheckInTime: string | null;
  CheckOutTime: string | null;
  Status: string | null;
  LateMinutes: number;
  EarlyLeaveMinutes: number;
  BreakMinutesTotal: number;
  Notes: string | null;
}

interface PayrollRow {
  WorkDate: string;
  BranchID: number | null;
  ActualHours: number | null;
  DailyWage: number | null;
  HourlyRateSnapshot: number | null;
  Status: string | null;
  Notes: string | null;
}

interface TargetRow {
  WorkDate: string;
  NetSalesAfterDiscount: number;
  TargetAmount: number;
  Status: string | null;
  CalculationBreakdownJson: string | null;
}

interface LedgerDayAgg {
  deductions: number;
  advances: number;
  notes: string[];
}

function normalizeSqlDate(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val.slice(0, 10);
  if (val instanceof Date) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function isMissingTableError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /Invalid object name/i.test(message);
}

async function queryRecordsetOrEmpty<T>(
  label: string,
  queryFn: () => Promise<{ recordset: T[] }>,
): Promise<T[]> {
  try {
    const result = await queryFn();
    return result.recordset ?? [];
  } catch (err) {
    if (isMissingTableError(err)) {
      console.warn(`[employee-monthly-payroll] ${label} unavailable, using empty set`);
      return [];
    }
    throw err;
  }
}

function buildWeeklyScheduleMap(rows: WeeklyScheduleRow[]): Map<number, WeeklyScheduleRow> {
  const map = new Map<number, WeeklyScheduleRow>();
  for (const row of rows) map.set(row.DayOfWeek, row);
  return map;
}

function resolveBaseSchedule(
  dateStr: string,
  weeklyMap: Map<number, WeeklyScheduleRow>,
  hasAnyScheduleRow: boolean,
): BarberSchedule {
  const dow = dowFromDateStr(dateStr);
  const row = weeklyMap.get(dow);

  if (row) {
    const isWorking = !!row.IsWorkingDay;
    if (isWorking && (!row.StartTime || !row.EndTime)) {
      return { isWorkingDay: false, start: null, end: null, source: 'TblEmpWorkSchedule' };
    }
    return {
      isWorkingDay: isWorking,
      start: row.StartTime,
      end: row.EndTime,
      source: 'TblEmpWorkSchedule',
    };
  }

  if (hasAnyScheduleRow) {
    return { isWorkingDay: false, start: null, end: null, source: 'TblEmpWorkSchedule' };
  }

  return { isWorkingDay: false, start: null, end: null, source: 'none' };
}

function groupOverridesByDate(rows: ScheduleOverride[]): Map<string, ScheduleOverride[]> {
  const map = new Map<string, ScheduleOverride[]>();
  for (const row of rows) {
    const key = normalizeSqlDate(row.OverrideDate);
    const list = map.get(key) ?? [];
    list.push(row);
    map.set(key, list);
  }
  return map;
}

function resolveEffectiveSchedule(
  empId: number,
  dateStr: string,
  weeklyMap: Map<number, WeeklyScheduleRow>,
  hasAnyScheduleRow: boolean,
  dayOffDates: Set<string>,
  overridesByDate: Map<string, ScheduleOverride[]>,
): {
  isDayOff: boolean;
  isScheduledWorkDay: boolean;
  scheduledStart: string | null;
  scheduledEnd: string | null;
} {
  const schedule = resolveBaseSchedule(dateStr, weeklyMap, hasAnyScheduleRow);
  const overrides = overridesByDate.get(dateStr) ?? [];

  const base = {
    isWorking: schedule.isWorkingDay,
    start: schedule.start ?? '00:00',
    end: schedule.end ?? '00:00',
  };
  const effective = applyOverrides(empId, dateStr, base, overrides);

  const isDayOffOverride = effective.appliedOverride?.Type === 'day_off';
  const isDayOff = dayOffDates.has(dateStr) || isDayOffOverride || !schedule.isWorkingDay;
  const isScheduledWorkDay = !isDayOff && effective.isWorking;

  const scheduledStart = isScheduledWorkDay
    ? (effective.start || schedule.start)
    : null;
  const scheduledEnd = isScheduledWorkDay
    ? (effective.end || schedule.end)
    : null;

  return { isDayOff, isScheduledWorkDay, scheduledStart, scheduledEnd };
}

function formatHoursAr(hours: number): string {
  const rounded = Math.round(hours * 100) / 100;
  if (Number.isInteger(rounded)) return `${rounded}س`;
  return `${rounded.toFixed(2)}س`;
}

function formatMoneyPlain(value: number): string {
  return new Intl.NumberFormat('ar-EG-u-nu-latn', {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  }).format(value);
}

function resolveBaseWageKind(method: string | null | undefined): BaseWageKind {
  const m = normalizePayrollMethod(method) ?? resolvePayrollMethod({ EmpID: 0, EmpName: '', PayrollMethod: method });
  if (m === 'hourly' || m === 'daily' || m === 'monthly') return m;
  return 'none';
}

function buildBaseWageNote(params: {
  method: BaseWageKind;
  actualHours: number | null;
  scheduledHours: number | null;
  baseWage: number | null;
  fullDayBase: number | null;
  hourlyRate: number | null;
}): { isPartialDay: boolean; noteAr: string | null } {
  const { method, actualHours, scheduledHours, baseWage, fullDayBase, hourlyRate } = params;

  if (method !== 'hourly') {
    if (method === 'daily' && baseWage != null && baseWage > 0) {
      return { isPartialDay: false, noteAr: `يومية ثابتة: ${formatMoneyPlain(baseWage)} ج.م` };
    }
    return { isPartialDay: false, noteAr: null };
  }

  if (
    actualHours == null ||
    scheduledHours == null ||
    scheduledHours <= 0 ||
    baseWage == null ||
    fullDayBase == null
  ) {
    if (hourlyRate != null && actualHours != null && baseWage != null) {
      return {
        isPartialDay: false,
        noteAr: `بالساعة: ${formatMoneyPlain(hourlyRate)} × ${formatHoursAr(actualHours)}`,
      };
    }
    return { isPartialDay: false, noteAr: null };
  }

  const isPartial =
    actualHours + 0.001 < scheduledHours && baseWage + 0.01 < fullDayBase;

  if (isPartial) {
    return {
      isPartialDay: true,
      noteAr: `اتحاسب أساسي ${formatMoneyPlain(baseWage)} بدل ${formatMoneyPlain(fullDayBase)} (${formatHoursAr(actualHours)} من ${formatHoursAr(scheduledHours)})`,
    };
  }

  if (hourlyRate != null) {
    return {
      isPartialDay: false,
      noteAr: `بالساعة: ${formatMoneyPlain(hourlyRate)} × ${formatHoursAr(actualHours)}`,
    };
  }

  return { isPartialDay: false, noteAr: null };
}

async function loadEmployee(
  employeeId: number,
  scope: { tenantId?: string | null; branchId?: number | null },
): Promise<EmployeeRow | null> {
  const db = await getPool();
  const result = await db.request()
    .input('empId', sql.Int, employeeId)
    .input('tenantId', sql.UniqueIdentifier, scope.tenantId || null)
    .input('hrBranchId', sql.Int, scope.branchId != null && scope.branchId > 0 ? scope.branchId : null)
    .query(`
    SELECT
      e.EmpID,
      e.EmpName,
      e.Job AS JobTitle,
      CASE WHEN ISNULL(e.isActive, 1) = 1 THEN 1 ELSE 0 END AS IsActiveFlag,
      e.EmploymentType,
      e.PayrollMethod,
      e.SalaryType,
      e.ManualHourlyRate,
      e.HourlyRate,
      e.DailyRate,
      e.BaseSalary,
      e.Salary,
      e.IsPayrollEnabled,
      CASE WHEN e.DefaultCheckInTime  IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), e.DefaultCheckInTime,  108), 5) ELSE NULL END AS DefaultCheckInTime,
      CASE WHEN e.DefaultCheckOutTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), e.DefaultCheckOutTime, 108), 5) ELSE NULL END AS DefaultCheckOutTime
    FROM dbo.TblEmp e
    WHERE e.EmpID = @empId
      AND (@tenantId IS NULL OR e.TenantId = @tenantId)
      AND (@hrBranchId IS NULL OR e.TenantId IN (SELECT tloc.TenantId FROM dbo.Location tloc WHERE tloc.LegacyBranchId = @hrBranchId))
  `);

  const row = result.recordset[0];
  if (!row) return null;

  return {
    EmpID: row.EmpID,
    EmpName: row.EmpName ?? '',
    JobTitle: row.JobTitle ?? null,
    isActive: !!row.IsActiveFlag,
    EmploymentType: row.EmploymentType ?? null,
    PayrollMethod: row.PayrollMethod ?? null,
    SalaryType: row.SalaryType ?? null,
    ManualHourlyRate: row.ManualHourlyRate != null ? Number(row.ManualHourlyRate) : null,
    HourlyRate: row.HourlyRate != null ? Number(row.HourlyRate) : null,
    DailyRate: row.DailyRate != null ? Number(row.DailyRate) : null,
    BaseSalary: row.BaseSalary != null ? Number(row.BaseSalary) : null,
    Salary: row.Salary != null ? Number(row.Salary) : null,
    IsPayrollEnabled: row.IsPayrollEnabled,
    DefaultCheckInTime: row.DefaultCheckInTime ?? null,
    DefaultCheckOutTime: row.DefaultCheckOutTime ?? null,
  };
}

export async function getEmployeeMonthlyPayrollReport(
  params: GetEmployeeMonthlyPayrollParams,
): Promise<EmployeeMonthlyPayrollReport | null> {
  const { employeeId, year, month, branchId } = params;
  const { startDate, endDateExclusive, endDate, calendarDays } = getMonthDateRange(year, month);
  const todayStr = getCairoTodayStr();

  const employee = await loadEmployee(employeeId, { tenantId: params.tenantId, branchId });
  if (!employee) return null;

  const db = await getPool();
  // VIP salary is effective-dated. For mid-month changes, prorate by covered
  // calendar days; do not count superseded hourly wages again.
  const monthlyDueResult = await db.request()
    .input('empId', sql.Int, employeeId)
    .input('branchId', sql.Int, branchId != null && branchId > 0 ? branchId : null)
    .input('monthStart', sql.Date, startDate)
    .query([
      'WITH segments AS (',
      'SELECT p.BranchID, p.PayType, p.MonthlySalary,',
      'CASE WHEN p.EffectiveFrom>@monthStart THEN p.EffectiveFrom ELSE @monthStart END AS SegmentStart,',
      'CASE WHEN p.EffectiveTo IS NOT NULL AND p.EffectiveTo<EOMONTH(@monthStart)',
      'THEN p.EffectiveTo ELSE EOMONTH(@monthStart) END AS SegmentEnd',
      'FROM dbo.TblEmpBranchPayrollPlan p',
      'WHERE p.EmpID=@empId AND p.IsActive=1',
      'AND (@branchId IS NULL OR p.BranchID=@branchId)',
      'AND p.EffectiveFrom<=EOMONTH(@monthStart)',
      'AND (p.EffectiveTo IS NULL OR p.EffectiveTo>=@monthStart)',
      '), activeSegments AS (',
      'SELECT s.*, a.NewPayrollScope FROM segments s',
      'OUTER APPLY (SELECT TOP 1 NewPayrollScope',
      'FROM dbo.TblEmpBranchPayrollAudit WHERE EmpID=@empId',
      'AND EffectiveFrom<=s.SegmentStart',
      'ORDER BY EffectiveFrom DESC,AuditID DESC) a',
      ") SELECT ISNULL(SUM(CASE WHEN PayType=N'monthly'",
      "AND NewPayrollScope=N'branch_monthly'",
      'THEN ROUND(CAST(MonthlySalary AS decimal(18,4)) *',
      'DATEDIFF(day,SegmentStart,DATEADD(day,1,SegmentEnd))',
      '/DAY(EOMONTH(@monthStart)),2) ELSE 0 END),0) AS Amount',
      'FROM activeSegments'
    ].join(' ').replaceAll("N''monthly''","N'monthly'").replaceAll("N''branch_monthly''","N'branch_monthly'"));
  const vipMonthlySalaryDue = roundMoney(Number(monthlyDueResult.recordset[0]?.Amount ?? 0));
  await ensureOverridesTable(db);
  try {
    await ensureAttendanceBreakSchema(db);
  } catch (err) {
    console.warn('[employee-monthly-payroll] ensureAttendanceBreakSchema skipped', err);
  }

  const [weeklyRows, dayOffRows, overrideRows, attendanceRows, payrollRows, targetRows, ledgerRows] =
    await Promise.all([
      queryRecordsetOrEmpty<WeeklyScheduleRow>('TblEmpWorkSchedule', () =>
        db.request().input('empId', sql.Int, employeeId).query(`
          SELECT
            DayOfWeek,
            IsWorkingDay,
            CASE WHEN StartTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), StartTime, 108), 5) ELSE NULL END AS StartTime,
            CASE WHEN EndTime   IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), EndTime,   108), 5) ELSE NULL END AS EndTime
          FROM dbo.TblEmpWorkSchedule
          WHERE EmpID = @empId
        `),
      ),

      queryRecordsetOrEmpty<{ OffDate: string }>('TblEmpDayOff', () =>
        db.request()
          .input('empId', sql.Int, employeeId)
          .input('startDate', sql.Date, startDate)
          .input('endDateExclusive', sql.Date, endDateExclusive)
          .query(`
            SELECT CONVERT(VARCHAR(10), OffDate, 120) AS OffDate
            FROM dbo.TblEmpDayOff
            WHERE EmpID = @empId
              AND OffDate >= @startDate
              AND OffDate < @endDateExclusive
              AND IsDeleted = 0
          `),
      ),

      queryRecordsetOrEmpty<ScheduleOverride>('TblEmpScheduleOverrides', () =>
        db.request()
          .input('empId', sql.Int, employeeId)
          .input('startDate', sql.Date, startDate)
          .input('endDateExclusive', sql.Date, endDateExclusive)
          .query(`
            SELECT
              OverrideID, EmpID,
              CONVERT(VARCHAR(10), OverrideDate, 120) AS OverrideDate,
              Type,
              CASE WHEN StartTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), StartTime, 108), 5) ELSE NULL END AS StartTime,
              CASE WHEN EndTime   IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), EndTime,   108), 5) ELSE NULL END AS EndTime,
              Reason, IsActive,
              CONVERT(VARCHAR(30), CreatedAt, 120) AS CreatedAt,
              CreatedBy
            FROM dbo.TblEmpScheduleOverrides
            WHERE EmpID = @empId
              AND OverrideDate >= @startDate
              AND OverrideDate < @endDateExclusive
              AND IsActive = 1
          `),
      ),

      // Attendance is employee-centric: load all branches (attendance board uses
      // employeeScope=all). Prefer session-branch row, else any with check-in.
      queryRecordsetOrEmpty<AttendanceRow>('TblEmpAttendance', () =>
        db.request()
          .input('empId', sql.Int, employeeId)
          .input('startDate', sql.Date, startDate)
          .input('endDateExclusive', sql.Date, endDateExclusive)
          .query(`
            SELECT
              CONVERT(VARCHAR(10), WorkDate, 120) AS WorkDate,
              BranchID,
              ID AS AttendanceID,
              CASE WHEN ScheduledStartTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), ScheduledStartTime, 108), 5) ELSE NULL END AS ScheduledStartTime,
              CASE WHEN ScheduledEndTime   IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), ScheduledEndTime,   108), 5) ELSE NULL END AS ScheduledEndTime,
              CASE WHEN CheckInTime  IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), CheckInTime,  108), 5) ELSE NULL END AS CheckInTime,
              CASE WHEN CheckOutTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), CheckOutTime, 108), 5) ELSE NULL END AS CheckOutTime,
              Status,
              ISNULL(LateMinutes, 0) AS LateMinutes,
              ISNULL(EarlyLeaveMinutes, 0) AS EarlyLeaveMinutes,
              ISNULL(BreakMinutesTotal, 0) AS BreakMinutesTotal,
              Notes
            FROM dbo.TblEmpAttendance
            WHERE EmpID = @empId
              AND WorkDate >= @startDate
              AND WorkDate < @endDateExclusive
          `),
      ),

      // Daily wage may live on the same branch as attendance (not always session).
      queryRecordsetOrEmpty<PayrollRow>('TblEmpDailyPayroll', () =>
        db.request()
          .input('empId', sql.Int, employeeId)
          .input('startDate', sql.Date, startDate)
          .input('endDateExclusive', sql.Date, endDateExclusive)
          .query(`
            SELECT
              CONVERT(VARCHAR(10), WorkDate, 120) AS WorkDate,
              BranchID,
              ActualHours,
              DailyWage,
              HourlyRateSnapshot,
              Status,
              Notes
            FROM dbo.TblEmpDailyPayroll
            WHERE EmpID = @empId
              AND WorkDate >= @startDate
              AND WorkDate < @endDateExclusive
              AND SupersededByPayrollRevisionID IS NULL
          `),
      ),

      queryRecordsetOrEmpty<TargetRow>('TblEmpDailyTarget', () => {
        const req = db.request()
          .input('empId', sql.Int, employeeId)
          .input('startDate', sql.Date, startDate)
          .input('endDateExclusive', sql.Date, endDateExclusive);
        if (branchId != null && branchId > 0) req.input('branchId', sql.Int, branchId);
        return req.query(`
            SELECT
              CONVERT(VARCHAR(10), WorkDate, 120) AS WorkDate,
              NetSalesAfterDiscount,
              TargetAmount,
              Status,
              CalculationBreakdownJson
            FROM dbo.TblEmpDailyTarget
            WHERE EmpID = @empId
              AND WorkDate >= @startDate
              AND WorkDate < @endDateExclusive
              ${branchId != null && branchId > 0 ? 'AND BranchID = @branchId' : ''}
          `);
      }),

      queryRecordsetOrEmpty<{
        EntryDate: string;
        EntryReason: string;
        Amount: number;
        Notes: string | null;
      }>('TblEmpLedgerEntry', () => {
        const req = db.request()
          .input('empId', sql.Int, employeeId)
          .input('startDate', sql.Date, startDate)
          .input('endDateExclusive', sql.Date, endDateExclusive);
        if (branchId != null && branchId > 0) req.input('branchId', sql.Int, branchId);
        return req.query(`
            SELECT
              CONVERT(VARCHAR(10), EntryDate, 120) AS EntryDate,
              EntryReason,
              Amount,
              Notes
            FROM dbo.TblEmpLedgerEntry
            WHERE EmpID = @empId
              AND IsVoided = 0
              AND EntryDate >= @startDate
              AND EntryDate < @endDateExclusive
              AND EntryReason IN (N'deduction', N'settlement', N'adjustment', N'advance')
              AND EntryDirection = N'debit'
              ${branchId != null && branchId > 0 ? 'AND BranchID = @branchId' : ''}
          `);
      }),
    ]);

  const weeklyMap = buildWeeklyScheduleMap(weeklyRows);
  const hasAnyScheduleRow = weeklyRows.length > 0;
  const dayOffDates = new Set(dayOffRows.map((r) => normalizeSqlDate(r.OffDate)));
  const overridesByDate = groupOverridesByDate(
    overrideRows.map((r) => ({ ...r, OverrideDate: normalizeSqlDate(r.OverrideDate) })),
  );

  const attendanceByDate = new Map<string, AttendanceRow[]>();
  for (const row of attendanceRows) {
    const key = normalizeSqlDate(row.WorkDate);
    const normalized: AttendanceRow = {
      ...row,
      WorkDate: key,
      BranchID: row.BranchID != null ? Number(row.BranchID) : null,
      BreakMinutesTotal: Number(row.BreakMinutesTotal ?? 0),
    };
    const list = attendanceByDate.get(key) ?? [];
    list.push(normalized);
    attendanceByDate.set(key, list);
  }
  const attendanceMap = new Map<string, AttendanceRow>();
  for (const [key, list] of attendanceByDate) {
    const preferred = preferAttendanceRowForDate(list, branchId);
    if (preferred) attendanceMap.set(key, preferred);
  }

  const payrollByDate = new Map<string, PayrollRow[]>();
  for (const row of payrollRows) {
    const key = normalizeSqlDate(row.WorkDate);
    const normalized: PayrollRow = {
      ...row,
      WorkDate: key,
      BranchID: row.BranchID != null ? Number(row.BranchID) : null,
      ActualHours: row.ActualHours != null ? Number(row.ActualHours) : null,
      DailyWage: row.DailyWage != null ? Number(row.DailyWage) : null,
      HourlyRateSnapshot: row.HourlyRateSnapshot != null ? Number(row.HourlyRateSnapshot) : null,
    };
    const list = payrollByDate.get(key) ?? [];
    list.push(normalized);
    payrollByDate.set(key, list);
  }
  const payrollMap = new Map<string, PayrollRow>();
  for (const [key, list] of payrollByDate) {
    const preferred = preferPayrollRowForDate(list, branchId);
    if (preferred) payrollMap.set(key, preferred);
  }

  const targetMap = new Map<string, TargetRow>();
  for (const row of targetRows) {
    targetMap.set(normalizeSqlDate(row.WorkDate), {
      ...row,
      WorkDate: normalizeSqlDate(row.WorkDate),
      NetSalesAfterDiscount: Number(row.NetSalesAfterDiscount ?? 0),
      TargetAmount: Number(row.TargetAmount ?? 0),
    });
  }

  const branchIdsNeeded = new Set<number>();
  for (const row of attendanceMap.values()) {
    if (row.BranchID != null && row.BranchID > 0) branchIdsNeeded.add(row.BranchID);
  }
  for (const row of payrollMap.values()) {
    if (row.BranchID != null && row.BranchID > 0) branchIdsNeeded.add(row.BranchID);
  }
  const branchMetaById = new Map<number, { branchCode: string; branchName: string }>();
  if (branchIdsNeeded.size > 0) {
    try {
      const branchResult = await db.request().query(`
        SELECT BranchID, BranchCode, BranchName
        FROM dbo.TblBranch
      `);
      for (const row of branchResult.recordset as Array<{
        BranchID: number;
        BranchCode: string | null;
        BranchName: string | null;
      }>) {
        const id = Number(row.BranchID);
        if (!branchIdsNeeded.has(id)) continue;
        branchMetaById.set(id, {
          branchCode: String(row.BranchCode ?? ''),
          branchName: String(row.BranchName ?? row.BranchCode ?? ''),
        });
      }
    } catch (err) {
      console.warn('[employee-monthly-payroll] branch meta load skipped', err);
    }
  }

  const ledgerByDate = new Map<string, LedgerDayAgg>();
  for (const row of ledgerRows) {
    const key = normalizeSqlDate(row.EntryDate);
    const cur = ledgerByDate.get(key) ?? { deductions: 0, advances: 0, notes: [] };
    const amount = roundMoney(Number(row.Amount ?? 0));
    if (row.EntryReason === 'advance') {
      cur.advances = roundMoney(cur.advances + amount);
    } else {
      cur.deductions = roundMoney(cur.deductions + amount);
      if (row.Notes) cur.notes.push(String(row.Notes));
    }
    ledgerByDate.set(key, cur);
  }

  const payrollMethod = resolveBaseWageKind(employee.PayrollMethod);
  const dates = generateMonthDates(year, month, calendarDays);
  const days: EmployeeMonthlyPayrollDayRow[] = [];

  let scheduledDays = 0;
  let attendanceDays = 0;
  let absentDays = 0;
  let incompleteAttendanceDays = 0;
  let partialHourlyDays = 0;
  let totalActualHours = 0;
  let totalScheduledHours = 0;
  let totalBaseWage = 0;
  let totalFullDayBase = 0;
  let totalBaseShortfall = 0;
  let totalDeductions = 0;
  let totalAdvances = 0;
  let totalTargetAmount = 0;
  let totalTargetSales = 0;

  for (const date of dates) {
    const isFutureDate = date > todayStr;
    const attendance = attendanceMap.get(date) ?? null;
    const payroll = payrollMap.get(date) ?? null;
    const target = targetMap.get(date) ?? null;
    const ledger = ledgerByDate.get(date) ?? { deductions: 0, advances: 0, notes: [] };

    const effective = resolveEffectiveSchedule(
      employeeId,
      date,
      weeklyMap,
      hasAnyScheduleRow,
      dayOffDates,
      overridesByDate,
    );

    let scheduledStart = effective.scheduledStart;
    let scheduledEnd = effective.scheduledEnd;

    if (attendance?.ScheduledStartTime && attendance?.ScheduledEndTime) {
      scheduledStart = attendance.ScheduledStartTime;
      scheduledEnd = attendance.ScheduledEndTime;
    } else if (!scheduledStart && !scheduledEnd && effective.isScheduledWorkDay) {
      scheduledStart = employee.DefaultCheckInTime;
      scheduledEnd = employee.DefaultCheckOutTime;
    }

    const scheduledHours = scheduledHoursFromTimes(scheduledStart, scheduledEnd);
    const checkIn = attendance?.CheckInTime ?? null;
    const checkOut = attendance?.CheckOutTime ?? null;
    const breakMinutes = attendance?.BreakMinutesTotal ?? 0;

    const lateMinutes =
      checkIn && scheduledStart
        ? (attendance?.LateMinutes ?? calcLateMinutes(checkIn, scheduledStart))
        : 0;
    const earlyLeaveMinutes =
      checkOut && scheduledEnd
        ? (attendance?.EarlyLeaveMinutes ?? calcEarlyLeaveMinutes(checkOut, scheduledEnd))
        : 0;

    const status = normalizeDailyAttendanceStatus({
      isFutureDate,
      isScheduledWorkDay: effective.isScheduledWorkDay,
      isDayOff: effective.isDayOff,
      checkIn,
      checkOut,
      attendanceStatus: attendance?.Status ?? null,
      lateMinutes,
      earlyLeaveMinutes,
    });

    let actualHours =
      payroll?.ActualHours != null && Number.isFinite(payroll.ActualHours)
        ? Number(payroll.ActualHours)
        : null;
    const liveHours =
      checkIn && checkOut
        ? computeNetWorkedHours(checkIn, checkOut, null, breakMinutes)
        : null;
    // Prefer live punches when they disagree with stale payroll (common after overnight OT fix).
    if (
      liveHours != null &&
      (actualHours == null || Math.abs(actualHours - liveHours) >= 0.05)
    ) {
      actualHours = liveHours;
    }

    const hourlyRate =
      payroll?.HourlyRateSnapshot != null && payroll.HourlyRateSnapshot > 0
        ? payroll.HourlyRateSnapshot
        : getEffectiveHourlyRate(employee, scheduledHours);

    let baseWage =
      payroll?.DailyWage != null && Number.isFinite(payroll.DailyWage)
        ? roundMoney(Number(payroll.DailyWage))
        : null;

    // If hours came from live punches (mismatch / missing payroll), recompute hourly wage.
    if (
      payrollMethod === 'hourly' &&
      hourlyRate != null &&
      actualHours != null &&
      liveHours != null &&
      (payroll?.ActualHours == null ||
        Math.abs(Number(payroll.ActualHours) - liveHours) >= 0.05)
    ) {
      baseWage = roundMoney(hourlyRate * actualHours);
    }

    let fullDayBase: number | null = null;
    if (payrollMethod === 'hourly' && hourlyRate != null && scheduledHours != null && scheduledHours > 0) {
      fullDayBase = roundMoney(hourlyRate * scheduledHours);
    } else if (payrollMethod === 'daily' && employee.DailyRate != null && employee.DailyRate > 0) {
      fullDayBase = roundMoney(Number(employee.DailyRate));
    } else if (
      payrollMethod === 'hourly' &&
      (employee.Salary != null || employee.BaseSalary != null) &&
      scheduledHours != null
    ) {
      const pot = Number(employee.Salary ?? employee.BaseSalary ?? 0);
      if (pot > 0) fullDayBase = roundMoney(pot);
    }

    if (baseWage == null && !isFutureDate && actualHours != null && payrollMethod === 'hourly' && hourlyRate != null) {
      baseWage = roundMoney(hourlyRate * actualHours);
    }
    if (baseWage == null && !isFutureDate && payrollMethod === 'daily' && checkIn && checkOut && fullDayBase != null) {
      baseWage = fullDayBase;
    }

    const { isPartialDay, noteAr: baseWageNoteAr } = buildBaseWageNote({
      method: payrollMethod,
      actualHours,
      scheduledHours,
      baseWage,
      fullDayBase,
      hourlyRate,
    });

    const targetSales = target ? roundMoney(target.NetSalesAfterDiscount) : null;
    const targetAmount = target ? roundMoney(target.TargetAmount) : null;
    const mtdSnap = parseMtdTargetSnapshot(target?.CalculationBreakdownJson);
    const mtdSales =
      mtdSnap.mtdSales != null ? roundMoney(mtdSnap.mtdSales) : null;
    const mtdTargetAmount =
      mtdSnap.mtdTargetAmount != null ? roundMoney(mtdSnap.mtdTargetAmount) : null;
    const targetBreakdown = mtdSnap.breakdown.map((b) => ({
      from: b.from,
      to: b.to,
      eligibleAmount: b.eligibleAmount,
      ratePercent: b.ratePercent,
      targetAmount: b.targetAmount,
    }));
    const targetPersistence: EmployeeMonthlyPayrollDayRow['targetPersistence'] = target
      ? 'generated'
      : 'not_generated';

    const dayBase = baseWage ?? 0;
    const dayTarget = targetAmount ?? 0;
    const dayNet = roundMoney(dayBase + dayTarget - ledger.deductions - ledger.advances);

    if (effective.isScheduledWorkDay) {
      scheduledDays += 1;
      if (scheduledHours != null) totalScheduledHours += scheduledHours;
    }
    if (checkIn) attendanceDays += 1;
    if (checkIn && !checkOut && !isFutureDate) incompleteAttendanceDays += 1;
    if (
      effective.isScheduledWorkDay &&
      !isFutureDate &&
      !effective.isDayOff &&
      !checkIn &&
      (status.statusCode === 'absent' || status.statusCode === 'no_attendance_record')
    ) {
      absentDays += 1;
    }
    if (isPartialDay) partialHourlyDays += 1;
    if (actualHours != null) totalActualHours += actualHours;
    if (baseWage != null) totalBaseWage += baseWage;
    if (fullDayBase != null && baseWage != null && checkIn) {
      totalFullDayBase += fullDayBase;
      if (isPartialDay) totalBaseShortfall += Math.max(0, fullDayBase - baseWage);
    }
    totalDeductions += ledger.deductions;
    totalAdvances += ledger.advances;
    if (targetAmount != null) totalTargetAmount += targetAmount;
    if (targetSales != null) totalTargetSales += targetSales;

    const sourceBranchId =
      attendance?.BranchID != null && Number(attendance.BranchID) > 0
        ? Number(attendance.BranchID)
        : payroll?.BranchID != null && Number(payroll.BranchID) > 0
          ? Number(payroll.BranchID)
          : null;
    const sourceBranchMeta =
      sourceBranchId != null ? branchMetaById.get(sourceBranchId) ?? null : null;

    days.push({
      date,
      dayNameAr: getArabicDayName(date),
      dayNumber: Number(date.slice(8, 10)),
      isFutureDate,
      isScheduledWorkDay: effective.isScheduledWorkDay,
      isDayOff: effective.isDayOff,
      scheduledStart,
      scheduledEnd,
      scheduledHours,
      checkIn,
      checkOut,
      attendanceBranchId: sourceBranchId,
      attendanceBranchCode: sourceBranchMeta?.branchCode ?? null,
      attendanceBranchName: sourceBranchMeta?.branchName ?? null,
      checkOutLabelAr: checkIn && !checkOut ? 'لم يسجل انصراف' : null,
      breakMinutes,
      actualHours: actualHours != null ? roundMoney(actualHours) : null,
      statusCode: status.statusCode,
      statusLabelAr: status.statusLabelAr,
      badgeVariant: status.badgeVariant,
      lateMinutes,
      earlyLeaveMinutes,
      payrollMethod,
      hourlyRate: hourlyRate != null ? roundMoney(hourlyRate) : null,
      baseWage,
      fullDayBase,
      isPartialDay,
      baseWageNoteAr,
      payrollStatus: payroll?.Status ?? null,
      payrollNotes: payroll?.Notes ?? null,
      deductions: ledger.deductions,
      advances: ledger.advances,
      deductionNotes: ledger.notes,
      targetSales,
      targetAmount,
      mtdSales,
      mtdTargetAmount,
      targetBreakdown,
      targetPersistence: target ? targetPersistence : effective.isScheduledWorkDay && !isFutureDate ? 'not_generated' : 'none',
      dayNet,
    });
  }

  totalActualHours = roundMoney(totalActualHours);
  totalScheduledHours = roundMoney(totalScheduledHours);
  totalBaseWage = roundMoney(totalBaseWage);
  totalFullDayBase = roundMoney(totalFullDayBase);
  totalBaseShortfall = roundMoney(totalBaseShortfall);
  totalDeductions = roundMoney(totalDeductions);
  totalAdvances = roundMoney(totalAdvances);
  totalTargetAmount = roundMoney(totalTargetAmount);
  totalTargetSales = roundMoney(totalTargetSales);

  const monthNet = roundMoney(totalBaseWage + vipMonthlySalaryDue + totalTargetAmount - totalDeductions - totalAdvances);

  return {
    employee: {
      id: employee.EmpID,
      name: employee.EmpName,
      job: employee.JobTitle,
      isActive: employee.isActive,
      employmentType: employee.EmploymentType ?? null,
      payrollMethod: employee.PayrollMethod ?? null,
      hourlyRate:
        employee.ManualHourlyRate ?? employee.HourlyRate ?? null,
      dailyRate: employee.DailyRate ?? null,
      baseSalary: vipMonthlySalaryDue > 0 ? vipMonthlySalaryDue : employee.BaseSalary ?? employee.Salary ?? null,
    },
    branch: {
      branchId: branchId != null && branchId > 0 ? branchId : 0,
      branchCode: '',
      branchName: '',
    },
    period: {
      year,
      month,
      monthLabelAr: getArabicMonthLabel(year, month),
      startDate,
      endDate,
      timezone: 'Africa/Cairo',
    },
    summary: {
      calendarDays,
      scheduledDays,
      attendanceDays,
      absentDays,
      incompleteAttendanceDays,
      partialHourlyDays,
      totalActualHours,
      totalScheduledHours,
      totalBaseWage,
      monthlySalaryDue: vipMonthlySalaryDue,
      totalFullDayBase,
      totalBaseShortfall,
      totalDeductions,
      totalAdvances,
      totalTargetAmount,
      totalTargetSales,
      monthNet,
    },
    days,
  };
}
