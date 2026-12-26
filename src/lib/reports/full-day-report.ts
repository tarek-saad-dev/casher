import 'server-only';
import { companyCashMovePredicate, companyInvoicePredicate } from '@/lib/reports/companyInvoiceScope';

import { getPool, sql } from '@/lib/db';
import { roundMoney } from '@/lib/reportMonthUtils';
import { getArabicDayName } from '@/lib/reports/reportFormatters';
import { resolveEmployeeWhatsAppPhone } from '@/lib/integrations/whatsapp/payload-builders';
import { getEmployeeLedgerSummary } from '@/lib/services/employeeLedgerService';
import { resolveLegacyBranchTenantId } from '@/platform/masterData/tenantScope';
import { loadBranchDayMonthlyPlans } from '@/lib/payroll/branchPayrollPlan';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';
import type {
  FullDayEmployeeAccountRow,
  FullDayEmployeeRow,
  FullDayGroupedMoneyLine,
  FullDayMoneyLine,
  FullDayMonthToDate,
  FullDayPaymentMethodRow,
  FullDayReport,
} from '@/lib/reports/full-day-report.types';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** حساب التسوية الداخلي للدفع المتعدد — نستبعده من عرض طرق الدفع */
const SPLIT_CLEARING_METHOD = 'دفع متعدد - حساب تسوية';

function liveCm(): string {
  return liveCashMovePredicate('cm');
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

async function queryOrEmpty<T>(label: string, fn: () => Promise<{ recordset: T[] }>): Promise<T[]> {
  try {
    const result = await fn();
    return result.recordset ?? [];
  } catch (err) {
    if (isMissingTableError(err)) {
      console.warn(`[full-day-report] ${label} unavailable`);
      return [];
    }
    throw err;
  }
}

function formatWorkDateLabelAr(workDate: string): string {
  const dayName = getArabicDayName(workDate);
  const d = new Date(`${workDate}T12:00:00`);
  const pretty = d.toLocaleDateString('ar-EG-u-nu-latn', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Africa/Cairo',
  });
  return `${dayName} · ${pretty}`;
}

/**
 * Default business date for a branch: prefers that branch's open business day
 * (TblNewDay.Status = 1) when branchId is provided, otherwise falls back to any
 * open day (legacy behavior) and finally today's Cairo date.
 */
export async function resolveDefaultBusinessDate(branchId?: number): Promise<string> {
  const db = await getPool();
  try {
    const request = db.request();
    let query = `
      SELECT TOP 1 NewDay FROM dbo.TblNewDay
      WHERE Status = 1
    `;
    if (branchId != null) {
      request.input('branchId', sql.Int, branchId);
      query += ` AND BranchID = @branchId`;
    }
    query += ` ORDER BY ID DESC`;
    const dayResult = await request.query(query);
    if (dayResult.recordset[0]?.NewDay) {
      return normalizeSqlDate(dayResult.recordset[0].NewDay);
    }
  } catch {
    /* fall through */
  }
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
}

// Phase 1E: branch-scoped report — every financial query below is filtered by BranchID.
// BusinessDayID is never required for inclusion (legacy rows can have a NULL BusinessDayID);
// rows are matched via BranchID + invDate instead.
export async function getFullDayReport(
  workDate: string,
  branchId: number,
): Promise<FullDayReport> {
  if (!DATE_RE.test(workDate)) {
    throw new Error('workDate يجب أن يكون بصيغة YYYY-MM-DD');
  }
  if (!Number.isInteger(branchId) || branchId <= 0) {
    throw new Error('branchId مطلوب وصحيح');
  }

  const db = await getPool();

  const [salesRows, incomeRows, expenseRows, payrollRows, targetRows] = await Promise.all([
    queryOrEmpty<{ invoiceCount: number; totalSales: number; customerCount: number }>(
      'sales',
      () =>
        db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
          SELECT
            COUNT(*) AS invoiceCount,
            ISNULL(SUM(h.GrandTotal), 0) AS totalSales,
            COUNT(DISTINCT h.ClientID) AS customerCount
          FROM dbo.TblinvServHead h
          WHERE CAST(h.invDate AS DATE) = @d
            AND h.invType = N'مبيعات'
            AND ${companyInvoicePredicate()}
            AND ISNULL(h.isActive, N'no') = N'no'
            AND h.BranchID = @branchId
        `),
    ),

    queryOrEmpty<{
      ID: number;
      Amount: number;
      CatName: string | null;
      PaymentMethod: string | null;
      Notes: string | null;
    }>('incomes', () =>
      db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
        SELECT TOP 40
          cm.ID,
          ISNULL(cm.GrandTolal, 0) AS Amount,
          cat.CatName,
          pm.PaymentMethod,
          cm.Notes
        FROM dbo.TblCashMove cm
        LEFT JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID
        LEFT JOIN dbo.TblPaymentMethods pm ON pm.PaymentID = cm.PaymentMethodID
        WHERE CAST(cm.invDate AS DATE) = @d
          AND cm.invType = N'ايرادات'
          AND ${companyCashMovePredicate()}
          AND ${liveCm()}
          AND cm.BranchID = @branchId
        ORDER BY cm.ID DESC
      `),
    ),

    queryOrEmpty<{
      ID: number;
      Amount: number;
      CatName: string | null;
      PaymentMethod: string | null;
      Notes: string | null;
    }>('expenses', () =>
      db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
        SELECT TOP 40
          cm.ID,
          ISNULL(cm.GrandTolal, 0) AS Amount,
          cat.CatName,
          pm.PaymentMethod,
          cm.Notes
        FROM dbo.TblCashMove cm
        LEFT JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID
        LEFT JOIN dbo.TblPaymentMethods pm ON pm.PaymentID = cm.PaymentMethodID
        WHERE CAST(cm.invDate AS DATE) = @d
          AND cm.invType = N'مصروفات'
          AND ${companyCashMovePredicate()}
          AND ${liveCm()}
          AND cm.inOut = N'out'
          AND cm.BranchID = @branchId
          AND NOT EXISTS (
            SELECT 1
            FROM dbo.TblExpCatEmpMap m
            WHERE m.ExpINID = cm.ExpINID
              AND m.IsActive = 1
              AND m.TxnKind = N'advance'
          )
        ORDER BY cm.ID DESC
      `),
    ),

    queryOrEmpty<{
      EmpID: number;
      EmpName: string;
      CheckInTime: string | null;
      CheckOutTime: string | null;
      ActualHours: number | null;
      AttendanceStatus: string | null;
      DailyWage: number;
      Status: string | null;
      WhatsApp: string | null;
      Mobile: string | null;
    }>('payroll', () =>
      db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
        SELECT
          p.EmpID,
          e.EmpName,
          CASE WHEN a.CheckInTime  IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), a.CheckInTime,  108), 5) ELSE NULL END AS CheckInTime,
          CASE WHEN a.CheckOutTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), a.CheckOutTime, 108), 5) ELSE NULL END AS CheckOutTime,
          p.ActualHours,
          a.Status AS AttendanceStatus,
          ISNULL(p.DailyWage, 0) AS DailyWage,
          p.Status,
          e.WhatsApp,
          e.Mobile
        FROM dbo.TblEmpDailyPayroll p
        INNER JOIN dbo.TblEmp e ON e.EmpID = p.EmpID
        LEFT JOIN dbo.TblEmpAttendance a
          ON a.EmpID = p.EmpID
         AND a.WorkDate = p.WorkDate
         AND a.BranchID = p.BranchID
        WHERE p.WorkDate = @d
          AND p.BranchID = @branchId
        ORDER BY e.EmpName
      `),
    ),

    queryOrEmpty<{
      EmpID: number;
      TargetAmount: number;
      NetSalesAfterDiscount: number;
      CalculationBreakdownJson: string | null;
    }>('targets', () =>
      db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
        SELECT
          EmpID,
          ISNULL(TargetAmount, 0) AS TargetAmount,
          ISNULL(NetSalesAfterDiscount, 0) AS NetSalesAfterDiscount,
          CalculationBreakdownJson
        FROM dbo.TblEmpDailyTarget
        WHERE WorkDate = @d
          AND BranchID = @branchId
      `),
    ),
  ]);

  const salesAgg = salesRows[0] ?? { invoiceCount: 0, totalSales: 0, customerCount: 0 };
  const salesTotal = roundMoney(Number(salesAgg.totalSales ?? 0));
  const invoiceCount = Number(salesAgg.invoiceCount ?? 0);
  const customerCount = Number(salesAgg.customerCount ?? 0);

  const incomeLines: FullDayMoneyLine[] = incomeRows.map((r) => ({
    id: Number(r.ID),
    label: r.CatName || 'إيراد',
    amount: roundMoney(Number(r.Amount ?? 0)),
    meta: [r.PaymentMethod, r.Notes].filter(Boolean).join(' · ') || null,
  }));
  let incomesTotalFull = roundMoney(incomeLines.reduce((s, l) => s + l.amount, 0));
  let incomesCount = incomeLines.length;
  try {
    const sumRes = await db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
      SELECT ISNULL(SUM(GrandTolal), 0) AS Total, COUNT(*) AS Cnt
      FROM dbo.TblCashMove cm
      WHERE CAST(invDate AS DATE) = @d
        AND invType = N'ايرادات'
        AND ${companyCashMovePredicate()}
         AND ${liveCm()}
        AND BranchID = @branchId
    `);
    incomesTotalFull = roundMoney(Number(sumRes.recordset[0]?.Total ?? incomesTotalFull));
    incomesCount = Number(sumRes.recordset[0]?.Cnt ?? incomesCount);
  } catch {
    /* keep */
  }

  const expenseLines: FullDayMoneyLine[] = expenseRows.map((r) => ({
    id: Number(r.ID),
    label: r.CatName || 'مصروف',
    amount: roundMoney(Number(r.Amount ?? 0)),
    meta: [r.PaymentMethod, r.Notes].filter(Boolean).join(' · ') || null,
  }));
  let expensesTotal = roundMoney(expenseLines.reduce((s, l) => s + l.amount, 0));
  let expensesCount = expenseLines.length;
  try {
    const sumRes = await db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
      SELECT ISNULL(SUM(cm.GrandTolal), 0) AS Total, COUNT(*) AS Cnt
      FROM dbo.TblCashMove cm
      WHERE CAST(cm.invDate AS DATE) = @d
        AND cm.invType = N'مصروفات'
          AND ${companyCashMovePredicate()}
          AND ${liveCm()}
        AND cm.inOut = N'out'
        AND cm.BranchID = @branchId
        AND NOT EXISTS (
          SELECT 1
          FROM dbo.TblExpCatEmpMap m
          WHERE m.ExpINID = cm.ExpINID
            AND m.IsActive = 1
            AND m.TxnKind = N'advance'
        )
    `);
    expensesTotal = roundMoney(Number(sumRes.recordset[0]?.Total ?? expensesTotal));
    expensesCount = Number(sumRes.recordset[0]?.Cnt ?? expensesCount);
  } catch {
    /* keep */
  }

  const targetByEmp = new Map<
    number,
    {
      amount: number;
      sales: number;
      mtdSales: number | null;
      mtdTargetAmount: number | null;
      breakdown: Array<{
        from: number;
        to: number | null;
        eligibleAmount: number;
        ratePercent: number;
        targetAmount: number;
      }> | null;
    }
  >();
  for (const t of targetRows) {
    let mtdSales: number | null = null;
    let mtdTargetAmount: number | null = null;
    let breakdown: Array<{
      from: number;
      to: number | null;
      eligibleAmount: number;
      ratePercent: number;
      targetAmount: number;
    }> | null = null;
    const rawJson = t.CalculationBreakdownJson;
    if (rawJson) {
      try {
        const parsed = JSON.parse(String(rawJson)) as Record<string, unknown>;
        if (parsed.mtdSales != null && Number.isFinite(Number(parsed.mtdSales))) {
          mtdSales = roundMoney(Number(parsed.mtdSales));
        }
        if (parsed.mtdTargetAmount != null && Number.isFinite(Number(parsed.mtdTargetAmount))) {
          mtdTargetAmount = roundMoney(Number(parsed.mtdTargetAmount));
        }
        if (Array.isArray(parsed.breakdown)) {
          breakdown = parsed.breakdown.map((b: Record<string, unknown>) => ({
            from: Number(b.from ?? 0),
            to: b.to == null ? null : Number(b.to),
            eligibleAmount: Number(b.eligibleAmount ?? 0),
            ratePercent: Number(b.ratePercent ?? 0),
            targetAmount: Number(b.targetAmount ?? 0),
          }));
        }
      } catch {
        /* ignore bad snapshot */
      }
    }
    targetByEmp.set(Number(t.EmpID), {
      amount: roundMoney(Number(t.TargetAmount ?? 0)),
      sales: roundMoney(Number(t.NetSalesAfterDiscount ?? 0)),
      mtdSales,
      mtdTargetAmount,
      breakdown,
    });
  }

  const employees: FullDayEmployeeRow[] = payrollRows.map((r) => {
    const empId = Number(r.EmpID);
    const target = targetByEmp.get(empId);
    const baseWage = roundMoney(Number(r.DailyWage ?? 0));
    const targetAmount = target?.amount ?? 0;
    const phone = resolveEmployeeWhatsAppPhone(r.WhatsApp, r.Mobile);
    return {
      empId,
      empName: String(r.EmpName ?? ''),
      checkIn: r.CheckInTime ?? null,
      checkOut: r.CheckOutTime ?? null,
      actualHours: r.ActualHours != null ? Number(r.ActualHours) : null,
      attendanceStatus: r.AttendanceStatus ?? null,
      baseWage,
      targetAmount,
      targetSales: target ? target.sales : null,
      mtdSales: target?.mtdSales ?? null,
      mtdTargetAmount: target?.mtdTargetAmount ?? null,
      targetBreakdown: target?.breakdown ?? null,
      dayTotal: roundMoney(baseWage + targetAmount),
      payrollStatus: r.Status ?? null,
      hasPhone: !!phone,
    };
  });

  const missingTargetEmpIds = [...targetByEmp.keys()].filter(
    (id) => !employees.some((e) => e.empId === id),
  );
  if (missingTargetEmpIds.length > 0) {
    const req = db.request();
    const placeholders = missingTargetEmpIds.map((id, i) => {
      const name = `t${i}`;
      req.input(name, sql.Int, id);
      return `@${name}`;
    });
    const nameRows = await req.query(`
      SELECT EmpID, EmpName, WhatsApp, Mobile
      FROM dbo.TblEmp
      WHERE EmpID IN (${placeholders.join(',')})
    `);
    for (const emp of nameRows.recordset as Array<{
      EmpID: number;
      EmpName: string;
      WhatsApp: string | null;
      Mobile: string | null;
    }>) {
      const target = targetByEmp.get(Number(emp.EmpID));
      if (!target) continue;
      employees.push({
        empId: Number(emp.EmpID),
        empName: String(emp.EmpName ?? ''),
        checkIn: null,
        checkOut: null,
        actualHours: null,
        attendanceStatus: null,
        baseWage: 0,
        targetAmount: target.amount,
        targetSales: target.sales,
        mtdSales: target.mtdSales,
        mtdTargetAmount: target.mtdTargetAmount,
        targetBreakdown: target.breakdown,
        dayTotal: target.amount,
        payrollStatus: null,
        hasPhone: !!resolveEmployeeWhatsAppPhone(emp.WhatsApp, emp.Mobile),
      });
    }
  }

  const attendanceOnlyRows = await queryOrEmpty<{
    EmpID: number;
    EmpName: string;
    CheckInTime: string | null;
    CheckOutTime: string | null;
    AttendanceStatus: string | null;
    WhatsApp: string | null;
    Mobile: string | null;
  }>('attendance-no-payroll', () =>
    db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
      SELECT
        a.EmpID,
        e.EmpName,
        CASE WHEN a.CheckInTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), a.CheckInTime, 108), 5) ELSE NULL END AS CheckInTime,
        CASE WHEN a.CheckOutTime IS NOT NULL THEN LEFT(CONVERT(VARCHAR(8), a.CheckOutTime, 108), 5) ELSE NULL END AS CheckOutTime,
        a.Status AS AttendanceStatus,
        e.WhatsApp,
        e.Mobile
      FROM dbo.TblEmpAttendance a
      INNER JOIN dbo.TblEmp e ON e.EmpID = a.EmpID
      WHERE a.WorkDate = @d
        AND a.BranchID = @branchId
        AND a.Status IN (N'Present', N'Late', N'EarlyLeave')
        AND NOT EXISTS (
          SELECT 1 FROM dbo.TblEmpDailyPayroll p
          WHERE p.EmpID = a.EmpID AND p.BranchID = a.BranchID AND p.WorkDate = a.WorkDate
        )
    `),
  );

  for (const row of attendanceOnlyRows) {
    const empId = Number(row.EmpID);
    if (employees.some((e) => e.empId === empId)) continue;
    const target = targetByEmp.get(empId);
    const phone = resolveEmployeeWhatsAppPhone(row.WhatsApp, row.Mobile);
    employees.push({
      empId,
      empName: String(row.EmpName ?? ''),
      checkIn: row.CheckInTime ?? null,
      checkOut: row.CheckOutTime ?? null,
      actualHours: null,
      attendanceStatus: row.AttendanceStatus ?? null,
      baseWage: 0,
      targetAmount: target?.amount ?? 0,
      targetSales: target?.sales ?? null,
      mtdSales: target?.mtdSales ?? null,
      mtdTargetAmount: target?.mtdTargetAmount ?? null,
      targetBreakdown: target?.breakdown ?? null,
      dayTotal: roundMoney(target?.amount ?? 0),
      payrollStatus: null,
      hasPhone: !!phone,
    });
  }

  employees.sort((a, b) => a.empName.localeCompare(b.empName, 'ar'));

  const wageTotal = roundMoney(employees.reduce((s, e) => s + e.baseWage, 0));
  const targetTotal = roundMoney(employees.reduce((s, e) => s + e.targetAmount, 0));
  const staffCostTotal = roundMoney(wageTotal + targetTotal);
  const presentCount = employees.filter((e) => !!e.checkIn).length;

  const totalIn = roundMoney(salesTotal + incomesTotalFull);
  const totalOut = roundMoney(expensesTotal + staffCostTotal);
  const net = roundMoney(totalIn - totalOut);

  const [
    operatingByCategoryRows,
    advancesByEmployeeRows,
    salesByPaymentRows,
    incomesByPaymentRows,
  ] = await Promise.all([
    queryOrEmpty<{
      CatName: string | null;
      Total: number;
      Cnt: number;
    }>('expenses-by-category', () =>
      db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
        SELECT
          ISNULL(cat.CatName, N'بدون تصنيف') AS CatName,
          ISNULL(SUM(cm.GrandTolal), 0) AS Total,
          COUNT(*) AS Cnt
        FROM dbo.TblCashMove cm
        LEFT JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID
        WHERE CAST(cm.invDate AS DATE) = @d
          AND cm.invType = N'مصروفات'
          AND ${companyCashMovePredicate()}
          AND ${liveCm()}
          AND cm.inOut = N'out'
          AND cm.BranchID = @branchId
          AND NOT EXISTS (
            SELECT 1
            FROM dbo.TblExpCatEmpMap m
            WHERE m.ExpINID = cm.ExpINID
              AND m.IsActive = 1
              AND m.TxnKind = N'advance'
          )
        GROUP BY ISNULL(cat.CatName, N'بدون تصنيف')
        ORDER BY SUM(cm.GrandTolal) DESC
      `),
    ),

    queryOrEmpty<{
      EmpID: number;
      EmpName: string;
      Total: number;
      Cnt: number;
    }>('advances-by-employee', () =>
      db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).query(`
        SELECT
          mapped.EmpID,
          e.EmpName,
          ISNULL(SUM(cm.GrandTolal), 0) AS Total,
          COUNT(*) AS Cnt
        FROM dbo.TblCashMove cm
        CROSS APPLY (
          SELECT TOP 1 m.EmpID
          FROM dbo.TblExpCatEmpMap m
          WHERE m.ExpINID = cm.ExpINID
            AND m.IsActive = 1
            AND m.TxnKind = N'advance'
          ORDER BY m.ID DESC
        ) mapped
        INNER JOIN dbo.TblEmp e ON e.EmpID = mapped.EmpID
        WHERE CAST(cm.invDate AS DATE) = @d
          AND cm.invType = N'مصروفات'
          AND ${companyCashMovePredicate()}
          AND ${liveCm()}
          AND cm.inOut = N'out'
          AND cm.BranchID = @branchId
        GROUP BY mapped.EmpID, e.EmpName
        ORDER BY SUM(cm.GrandTolal) DESC
      `),
    ),

    // مبيعات اليوم موزّعة على طرق الدفع — نقرأ من TblinvServPayment (التوزيع الفعلي)
    // مع رجوع لطريقة الفاتورة للفواتير القديمة، واستبعاد حساب التسوية الداخلي.
    queryOrEmpty<{ method: string; Total: number; Cnt: number }>(
      'sales-by-payment',
      () =>
        db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).input('clearing', sql.NVarChar(60), SPLIT_CLEARING_METHOD).query(`
          WITH DayInvoices AS (
            SELECT h.invID, h.invType, h.PaymentMethodID,
                   COALESCE(NULLIF(h.Payment, 0), h.GrandTotal, 0) AS PayValue
            FROM dbo.TblinvServHead h
            WHERE CAST(h.invDate AS DATE) = @d
              AND h.invType = N'مبيعات'
            AND ${companyInvoicePredicate()}
              AND ISNULL(h.isActive, N'no') = N'no'
              AND h.BranchID = @branchId
          ),
          PayRows AS (
            SELECT p.PaymentMethodID, ISNULL(p.PayValue, 0) AS PayValue
            FROM dbo.TblinvServPayment p
            INNER JOIN DayInvoices h ON h.invID = p.invID AND h.invType = p.invType
            WHERE ISNULL(p.PayValue, 0) > 0
          ),
          FallbackRows AS (
            SELECT h.PaymentMethodID, h.PayValue
            FROM DayInvoices h
            WHERE h.PaymentMethodID IS NOT NULL AND h.PayValue > 0
              AND NOT EXISTS (
                SELECT 1 FROM dbo.TblinvServPayment p
                WHERE p.invID = h.invID AND p.invType = h.invType AND ISNULL(p.PayValue, 0) > 0
              )
          ),
          AllRows AS (
            SELECT PaymentMethodID, PayValue FROM PayRows
            UNION ALL
            SELECT PaymentMethodID, PayValue FROM FallbackRows
          )
          SELECT
            ISNULL(pm.PaymentMethod, N'غير محدد') AS method,
            COUNT(*) AS Cnt,
            ISNULL(SUM(ar.PayValue), 0) AS Total
          FROM AllRows ar
          LEFT JOIN dbo.TblPaymentMethods pm ON pm.PaymentID = ar.PaymentMethodID
          WHERE ISNULL(pm.PaymentMethod, N'') <> @clearing
          GROUP BY pm.PaymentMethod
        `),
    ),

    // إيرادات أخرى موزّعة على طرق الدفع
    queryOrEmpty<{ method: string; Total: number; Cnt: number }>(
      'incomes-by-payment',
      () =>
        db.request().input('d', sql.Date, workDate).input('branchId', sql.Int, branchId).input('clearing', sql.NVarChar(60), SPLIT_CLEARING_METHOD).query(`
          SELECT
            ISNULL(pm.PaymentMethod, N'غير محدد') AS method,
            COUNT(*) AS Cnt,
            ISNULL(SUM(cm.GrandTolal), 0) AS Total
          FROM dbo.TblCashMove cm
          LEFT JOIN dbo.TblPaymentMethods pm ON pm.PaymentID = cm.PaymentMethodID
          WHERE CAST(cm.invDate AS DATE) = @d
            AND cm.invType = N'ايرادات'
          AND ${companyCashMovePredicate()}
          AND ${liveCm()}
            AND cm.BranchID = @branchId
            AND ISNULL(pm.PaymentMethod, N'') <> @clearing
          GROUP BY pm.PaymentMethod
        `),
    ),
  ]);

  const operatingByCategory: FullDayGroupedMoneyLine[] = operatingByCategoryRows.map((r) => ({
    key: `cat:${r.CatName ?? 'none'}`,
    label: r.CatName || 'بدون تصنيف',
    amount: roundMoney(Number(r.Total ?? 0)),
    count: Number(r.Cnt ?? 0),
    meta: Number(r.Cnt ?? 0) > 1
      ? `${Number(r.Cnt)} \u062d\u0631\u0643\u0627\u062a`
      : '\u062d\u0631\u0643\u0629',
  }));

  const advancesByEmployee: FullDayGroupedMoneyLine[] = advancesByEmployeeRows.map((r) => {
    const count = Number(r.Cnt ?? 0);
    return {
      key: `emp:${r.EmpID}`,
      label: String(r.EmpName ?? 'موظف'),
      amount: roundMoney(Number(r.Total ?? 0)),
      count,
      meta: count > 1
        ? `${count} \u0633\u0644\u0641 \u0645\u062c\u0645\u0639\u0629`
        : '\u0633\u0644\u0641\u0629',
    };
  });

  const advancesTotal = roundMoney(
    advancesByEmployee.reduce((s, r) => s + r.amount, 0),
  );
  const treasuryOutTotal = roundMoney(expensesTotal + advancesTotal);
  const treasuryInTotal = totalIn;
  const treasuryNet = roundMoney(treasuryInTotal - treasuryOutTotal);

  // توزيع الفلوس الداخلة (مبيعات + إيرادات) على طرق الدفع
  const paymentMixMap = new Map<
    string,
    { salesTotal: number; incomesTotal: number; count: number }
  >();
  const bumpPaymentMix = (
    method: string | null | undefined,
    amount: number,
    count: number,
    kind: 'sales' | 'incomes',
  ) => {
    const key = (method && method.trim()) || 'غير محدد';
    const entry =
      paymentMixMap.get(key) ?? { salesTotal: 0, incomesTotal: 0, count: 0 };
    if (kind === 'sales') entry.salesTotal += amount;
    else entry.incomesTotal += amount;
    entry.count += count;
    paymentMixMap.set(key, entry);
  };
  for (const r of salesByPaymentRows) {
    bumpPaymentMix(r.method, Number(r.Total ?? 0), Number(r.Cnt ?? 0), 'sales');
  }
  for (const r of incomesByPaymentRows) {
    bumpPaymentMix(r.method, Number(r.Total ?? 0), Number(r.Cnt ?? 0), 'incomes');
  }
  const paymentMixTotalRaw = [...paymentMixMap.values()].reduce(
    (s, e) => s + e.salesTotal + e.incomesTotal,
    0,
  );
  const paymentMixRows: FullDayPaymentMethodRow[] = [...paymentMixMap.entries()]
    .map(([method, e]) => {
      const total = roundMoney(e.salesTotal + e.incomesTotal);
      return {
        method,
        salesTotal: roundMoney(e.salesTotal),
        incomesTotal: roundMoney(e.incomesTotal),
        total,
        count: e.count,
        percent:
          paymentMixTotalRaw > 0
            ? Math.round((total / paymentMixTotalRaw) * 1000) / 10
            : 0,
      };
    })
    .filter((r) => r.total > 0.009)
    .sort((a, b) => b.total - a.total);
  const paymentMixSalesTotal = roundMoney(
    paymentMixRows.reduce((s, r) => s + r.salesTotal, 0),
  );
  const paymentMixIncomesTotal = roundMoney(
    paymentMixRows.reduce((s, r) => s + r.incomesTotal, 0),
  );
  const paymentMixTotal = roundMoney(
    paymentMixRows.reduce((s, r) => s + r.total, 0),
  );

  // تراكمي من أول الشهر حتى تاريخ التقرير (شامل اليوم)
  const monthStart = `${workDate.slice(0, 7)}-01`;
  const sumOne = async (
    label: string,
    query: string,
  ): Promise<number> => {
    const rows = await queryOrEmpty<{ Total: number }>(label, () =>
      db
        .request()
        .input('from', sql.Date, monthStart)
        .input('to', sql.Date, workDate)
        .input('branchId', sql.Int, branchId)
        .query(query),
    );
    return roundMoney(Number(rows[0]?.Total ?? 0));
  };

  const [
    mtdSales,
    mtdIncomes,
    mtdExpenses,
    mtdAdvances,
    mtdStaffBase,
    mtdStaffTarget,
  ] = await Promise.all([
    sumOne(
      'mtd-sales',
      `SELECT ISNULL(SUM(h.GrandTotal), 0) AS Total
       FROM dbo.TblinvServHead h
       WHERE CAST(h.invDate AS DATE) BETWEEN @from AND @to
         AND h.invType = N'مبيعات'
            AND ${companyInvoicePredicate()}
         AND ISNULL(h.isActive, N'no') = N'no'
         AND h.BranchID = @branchId`,
    ),
    sumOne(
      'mtd-incomes',
      `SELECT ISNULL(SUM(GrandTolal), 0) AS Total
       FROM dbo.TblCashMove cm
       WHERE CAST(invDate AS DATE) BETWEEN @from AND @to
         AND invType = N'ايرادات'
        AND ${companyCashMovePredicate()}
         AND ${liveCm()}
         AND BranchID = @branchId`,
    ),
    sumOne(
      'mtd-expenses',
      `SELECT ISNULL(SUM(cm.GrandTolal), 0) AS Total
       FROM dbo.TblCashMove cm
       WHERE CAST(cm.invDate AS DATE) BETWEEN @from AND @to
         AND cm.invType = N'مصروفات'
          AND ${companyCashMovePredicate()}
          AND ${liveCm()}
         AND cm.inOut = N'out'
         AND cm.BranchID = @branchId
         AND NOT EXISTS (
           SELECT 1 FROM dbo.TblExpCatEmpMap m
           WHERE m.ExpINID = cm.ExpINID AND m.IsActive = 1 AND m.TxnKind = N'advance'
         )`,
    ),
    sumOne(
      'mtd-advances',
      `SELECT ISNULL(SUM(cm.GrandTolal), 0) AS Total
       FROM dbo.TblCashMove cm
       WHERE CAST(cm.invDate AS DATE) BETWEEN @from AND @to
         AND cm.invType = N'مصروفات'
          AND ${companyCashMovePredicate()}
          AND ${liveCm()}
         AND cm.inOut = N'out'
         AND cm.BranchID = @branchId
         AND EXISTS (
           SELECT 1 FROM dbo.TblExpCatEmpMap m
           WHERE m.ExpINID = cm.ExpINID AND m.IsActive = 1 AND m.TxnKind = N'advance'
         )`,
    ),
    sumOne(
      'mtd-staff-base',
      `SELECT ISNULL(SUM(DailyWage), 0) AS Total
       FROM dbo.TblEmpDailyPayroll
       WHERE WorkDate BETWEEN @from AND @to
         AND BranchID = @branchId`,
    ),
    sumOne(
      'mtd-staff-target',
      `SELECT ISNULL(SUM(TargetAmount), 0) AS Total
       FROM dbo.TblEmpDailyTarget
       WHERE WorkDate BETWEEN @from AND @to
         AND BranchID = @branchId`,
    ),
  ]);

  const monthToDate: FullDayMonthToDate = {
    month: workDate.slice(0, 7),
    fromDate: monthStart,
    toDate: workDate,
    sales: mtdSales,
    incomes: mtdIncomes,
    operatingExpenses: mtdExpenses,
    staffBase: mtdStaffBase,
    staffTarget: mtdStaffTarget,
    advances: mtdAdvances,
    netProfit: roundMoney(
      mtdSales + mtdIncomes - mtdExpenses - mtdStaffBase - mtdStaffTarget,
    ),
    treasuryNet: roundMoney(mtdSales + mtdIncomes - mtdExpenses - mtdAdvances),
  };

  const payrollMonth = workDate.slice(0, 7);
  const monthlyPlans = await loadBranchDayMonthlyPlans(branchId, workDate);
  let monthlyLedgerByEmp = new Map<number, number>();
  try {
    const monthlyLedgerRows = await db
      .request()
      .input('branchId', sql.Int, branchId)
      .input('month', sql.NVarChar(7), payrollMonth)
      .query(`
        SELECT EmpID, ISNULL(Amount, 0) AS Amount
        FROM dbo.TblEmpLedgerEntry
        WHERE BranchID = @branchId
          AND PayrollMonth = @month
          AND EntryReason = N'monthly_salary'
          AND IsVoided = 0
      `);
    monthlyLedgerByEmp = new Map(
      (monthlyLedgerRows.recordset as Array<{ EmpID: number; Amount: number }>).map((r) => [
        Number(r.EmpID),
        roundMoney(Number(r.Amount ?? 0)),
      ]),
    );
  } catch (err) {
    console.warn('[full-day-report] monthly salary ledger unavailable', err);
  }

  const advancesTodayByEmp = new Map(
    advancesByEmployee.map((r) => {
      const empId = Number(String(r.key).replace(/^emp:/, ''));
      return [empId, r.amount] as const;
    }),
  );

  let ledgerByEmp = new Map<number, { empName: string; balance: number }>();
  try {
    const ledgerSummary = await getEmployeeLedgerSummary(payrollMonth, branchId, {
      tenantId: await resolveLegacyBranchTenantId(branchId),
    });
    ledgerByEmp = new Map(
      ledgerSummary.employees.map((e) => [
        e.empId,
        { empName: e.empName, balance: roundMoney(e.balance) },
      ]),
    );
  } catch (err) {
    console.warn('[full-day-report] ledger summary unavailable', err);
  }

  const ledgerEmpIdsWithBalance = [...ledgerByEmp.entries()]
    .filter(([, v]) => Math.abs(v.balance) > 0.009)
    .map(([id]) => id);

  const accountEmpIds = new Set<number>([
    ...employees.map((e) => e.empId),
    ...advancesTodayByEmp.keys(),
    ...ledgerEmpIdsWithBalance,
    ...monthlyPlans.keys(),
  ]);

  const accountRows: FullDayEmployeeAccountRow[] = [...accountEmpIds].map((empId) => {
    const dayEmp = employees.find((e) => e.empId === empId);
    const ledger = ledgerByEmp.get(empId);
    const dayBase = dayEmp?.baseWage ?? 0;
    const dayTarget = dayEmp?.targetAmount ?? 0;
    const monthlyPlan = monthlyPlans.get(empId);
    const monthlySalary = monthlyPlan?.monthlySalary ?? null;
    const payType: FullDayEmployeeAccountRow['payType'] = monthlySalary != null
      ? 'monthly'
      : dayBase > 0 || dayTarget > 0
        ? 'hourly'
        : null;
    return {
      empId,
      empName: dayEmp?.empName || ledger?.empName || `موظف #${empId}`,
      dayBase,
      dayTarget,
      mtdTargetAmount: dayEmp?.mtdTargetAmount ?? null,
      mtdSales: dayEmp?.mtdSales ?? null,
      targetBreakdown: dayEmp?.targetBreakdown ?? null,
      dayTotal: roundMoney(dayBase + dayTarget),
      advancesToday: advancesTodayByEmp.get(empId) ?? 0,
      ledgerBalance: ledger?.balance ?? 0,
      payType,
      monthlySalary,
      monthlySalaryLedger: monthlyLedgerByEmp.get(empId) ?? null,
    };
  });

  accountRows.sort((a, b) => a.empName.localeCompare(b.empName, 'ar'));

  // Keep employees with activity or non-zero balance
  const visibleAccounts = accountRows.filter(
    (r) =>
      r.dayTotal > 0 ||
      r.advancesToday > 0 ||
      Math.abs(r.ledgerBalance) > 0.009 ||
      (r.monthlySalary != null && r.monthlySalary > 0) ||
      employees.some((e) => e.empId === r.empId),
  );

  return {
    workDate,
    workDateLabelAr: formatWorkDateLabelAr(workDate),
    timezone: 'Africa/Cairo',
    sales: {
      total: salesTotal,
      invoiceCount,
      customerCount,
      averageInvoice: invoiceCount > 0 ? roundMoney(salesTotal / invoiceCount) : 0,
    },
    incomes: {
      total: incomesTotalFull,
      count: incomesCount,
      lines: incomeLines,
    },
    expenses: {
      total: expensesTotal,
      count: expensesCount,
      lines: expenseLines,
    },
    payroll: {
      wageTotal,
      targetTotal,
      staffCostTotal,
      employeeCount: employees.length,
      presentCount,
      employees,
    },
    profit: {
      totalIn,
      totalOut,
      net,
    },
    ownerDay: {
      sales: salesTotal,
      incomes: incomesTotalFull,
      operatingExpenses: expensesTotal,
      staffBase: wageTotal,
      staffTarget: targetTotal,
      staffCost: staffCostTotal,
      totalIn,
      totalOut,
      net,
    },
    employeeAccounts: {
      payrollMonth,
      totalDayCost: roundMoney(visibleAccounts.reduce((s, r) => s + r.dayTotal, 0)),
      totalAdvancesToday: roundMoney(
        visibleAccounts.reduce((s, r) => s + r.advancesToday, 0),
      ),
      totalLedgerBalance: roundMoney(
        visibleAccounts.reduce((s, r) => s + r.ledgerBalance, 0),
      ),
      rows: visibleAccounts,
    },
    treasury: {
      inflows: {
        sales: salesTotal,
        incomes: incomesTotalFull,
        total: treasuryInTotal,
      },
      outflows: {
        operatingTotal: expensesTotal,
        advancesTotal,
        total: treasuryOutTotal,
        operatingByCategory,
        advancesByEmployee,
      },
      net: treasuryNet,
    },
    paymentMix: {
      total: paymentMixTotal,
      salesTotal: paymentMixSalesTotal,
      incomesTotal: paymentMixIncomesTotal,
      rows: paymentMixRows,
    },
    monthToDate,
    whatsapp: {
      readyToSend: employees.filter((e) => e.hasPhone && (e.checkIn || e.baseWage > 0 || e.targetAmount > 0)).length,
      missingPhone: employees.filter((e) => !e.hasPhone && (e.checkIn || e.baseWage > 0 || e.targetAmount > 0)).length,
    },
  };
}
