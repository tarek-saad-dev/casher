import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { getPool, sql } from '@/lib/db';
import { companyInvoicePredicate } from '@/lib/reports/companyInvoiceScope';
import { buildTreasuryInvoiceReconciliation, summarizeTreasuryInvoicePeriod, type ReconciliationInvoice } from '@/lib/reports/treasuryInvoiceReconciliation';
import type { DetailLineForAllocation } from '@/lib/services/employeeInvoiceAllocation';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';
import { dailyTreasuryIncomeSql } from '@/lib/treasury/dailyIncomeSql';
import type { TreasuryIncomeGroup, TreasurySaleLine } from '@/lib/treasury/incomeBreakdown';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';

const headers = { 'Cache-Control': 'private, no-store' };
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers });

function validDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function optionalId(value: string | null): number | null {
  if (value === null) return null;
  return /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647 ? Number(value) : NaN;
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requirePageAccess('/treasury/daily');
    if (!isAuthResult(auth)) return auth;
    if (!auth.isSuperAdmin && !auth.roles.some(role => ['admin', 'manager', 'accountant'].includes(role))) {
      return json({ error: 'غير مصرح بعرض مطابقة تقارير الخزنة' }, 403);
    }
    const employeeReport = await requirePageAccess('/admin/reports/employee-services');
    if (!isAuthResult(employeeReport)) return employeeReport;
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;
    if (!branch.canViewReports) return json({ error: 'غير مصرح بعرض تقارير هذا الفرع' }, 403);

    const params = request.nextUrl.searchParams;
    const fromDate = params.get('dateFrom');
    const toDate = params.get('dateTo');
    const newDay = params.get('newDay');
    const businessDayCashOnly = params.get('cashDateBasis') === 'business-day';
    const shiftMoveId = optionalId(params.get('shiftMoveId'));
    const userId = optionalId(params.get('userId'));
    if (optionalId(params.get('expectedBranchId')) !== branch.branchId) {
      return json({ error: 'الفرع اتغير. افتح المطابقة من جديد.' }, 409);
    }
    if (!validDate(fromDate) || !validDate(toDate) || toDate < fromDate
      || (Date.parse(toDate) - Date.parse(fromDate)) / 86400000 >= 62
      || (newDay !== null && !validDate(newDay)) || (businessDayCashOnly && newDay === null)
      || Number.isNaN(shiftMoveId) || Number.isNaN(userId)) {
      return json({ error: 'اختار فترة صحيحة لا تزيد عن ٦٢ يوم وفلاتر خزنة صالحة.' }, 400);
    }
    const db = await getPool();
    const tenantId = await tenantIdForBranchContext(branch, db);
    const clauses = ['cm.BranchID = @branchId'];
    const bindings: Record<string, string | number> = {};
    appendTreasuryCashMoveFilters(clauses, bindings, {
      newDay, dateFrom: businessDayCashOnly ? null : fromDate,
      dateTo: businessDayCashOnly ? null : toDate, shiftMoveId, userId,
    });
    const whereClause = clauses.join(' AND ');
    const bookedCohort = `CAST(h.invDate AS date) >= @dateFrom AND CAST(h.invDate AS date) <= @dateTo
      AND h.invType = N'مبيعات' AND ${companyInvoicePredicate()}`;
    const selectedReceipt = `EXISTS (
      SELECT 1 FROM dbo.TblCashMove cm
      LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
      WHERE ${whereClause} AND cm.inOut = N'in' AND cm.invID = h.invID AND cm.invType = h.invType
    )`;
    const cmd = db.request().input('branchId', sql.Int, branch.branchId).input('tenantId', sql.UniqueIdentifier, tenantId);
    if (businessDayCashOnly) cmd.input('dateFrom', sql.Date, fromDate).input('dateTo', sql.Date, toDate);
    for (const [name, value] of Object.entries(bindings)) {
      cmd.input(name, name === 'shiftMoveId' || name === 'userId' ? sql.Int : sql.Date, value);
    }
    const { recordsets } = await cmd.query(`
      SELECT TOP (5001) h.invID, h.invType, h.SubTotal AS subTotal, h.GrandTotal AS grandTotal, h.DisVal AS disVal,
        CONVERT(char(10), h.invDate, 23) AS invoiceDate,
        CASE WHEN ${bookedCohort} THEN 1 ELSE 0 END AS employeeCohort,
        CASE WHEN ${companyInvoicePredicate()} THEN 0 ELSE 1 END AS productOnlyExcluded
      FROM dbo.TblinvServHead h
      WHERE h.BranchID = @branchId AND ( (${bookedCohort}) OR (
        h.invType IN (N'مبيعات', N'مبيعات بالكارت') AND ${selectedReceipt}
      ));
      SELECT TOP (40001) d.ID AS detailId, h.invID, h.invType, d.EmpID AS empId, d.ProID AS proId,
        CASE WHEN ISNULL(d.SValue, 0) > 0 THEN ISNULL(d.SValue, 0) - ISNULL(d.DisVal, 0)
             ELSE ISNULL(d.Qty, 1) * ISNULL(d.SPrice, 0) - ISNULL(d.DisVal, 0) END AS lineTotal
      FROM dbo.TblinvServHead h
      INNER JOIN dbo.TblinvServDetail d ON d.invID = h.invID AND d.invType = h.invType
      WHERE h.BranchID = @branchId AND ${bookedCohort} AND d.EmpID IS NOT NULL AND d.ProID IS NOT NULL;
      SELECT ISNULL(SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END), 0) AS treasuryTotal
      FROM dbo.TblCashMove cm
      LEFT JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID
      LEFT JOIN dbo.TblPaymentMethods pm ON cm.PaymentMethodID = pm.PaymentID
      LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
      WHERE ${whereClause};
      ${dailyTreasuryIncomeSql(whereClause)}
    `);
    const [heads, details, amounts, cashGroups, cashLines] = recordsets as unknown as [
      Array<Omit<ReconciliationInvoice, 'employeeCohort' | 'productOnlyExcluded'> & { employeeCohort: number; productOnlyExcluded: number }>,
      Array<Omit<DetailLineForAllocation, 'empName'>>,
      { treasuryTotal: number }[],
      TreasuryIncomeGroup[],
      TreasurySaleLine[],
    ];
    if (heads.length > 5000 || details.length > 40000 || cashGroups.length > 40000 || cashLines.length > 40000) {
      return json({ error: 'النتائج كثيرة. اختار فترة أقصر عشان التقرير يرجع كل الفواتير.' }, 413);
    }
    const bridge = buildTreasuryInvoiceReconciliation({
      branchId: branch.branchId, fromDate, toDate,
      headers: heads.map(row => ({ ...row, employeeCohort: row.employeeCohort === 1, productOnlyExcluded: row.productOnlyExcluded === 1 })),
      employeeLines: details.map(row => ({ ...row, empName: '' })),
      cashGroups, cashLines, treasuryTotal: amounts[0].treasuryTotal,
    });
    if (!bridge) return json({ error: 'الأرقام ما اتطابقتش أثناء القراءة. أعد تحميل التقرير.' }, 409);
    if (params.get('view') === 'period-summary') {
      return json({ branchId: branch.branchId, periodSummary: summarizeTreasuryInvoicePeriod(bridge) });
    }
    return json({ ...bridge, branchName: branch.branchName, treasuryFilters: { newDay, shiftMoveId, userId, businessDayCashOnly } });
  } catch {
    return json({ error: 'تعذر تحميل مطابقة الفواتير والخزنة.' }, 500);
  }
}
