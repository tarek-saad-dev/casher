import 'server-only';

import { getPool, sql } from '@/lib/db';
import { requireHrTenantId } from '@/lib/hr/hrTenantScope';
import { roundMoney } from '@/lib/reportMonthUtils';
import { companyInvoicePredicate } from '@/lib/reports/companyInvoiceScope';
import {
  allocateEmployeeInvoiceRevenue,
  type DetailLineForAllocation,
} from '@/lib/services/employeeInvoiceAllocation';
import { aggregateEmployeeServiceBreakdown } from '@/lib/services/employeeServiceBreakdown';
import { resolveTenantServiceCatalog } from '@/lib/services/tenantServiceCatalog.server';
import { applyCutPassTargetValues } from '@/lib/cut-pass/targetValues';
import { readCutPassTargetRows } from '@/lib/cut-pass/sql';
import {
  excludePackageRevenueFromTargetAllocation,
  type TargetInvoiceHeader,
} from './excludePackageFromTargetSales';
import { assertValidWorkDate } from './target.validation';

/** Same line expression as GET /api/reports/employee-services */
export const EMPLOYEE_TARGET_LINE_TOTAL_SQL = `
  CASE
    WHEN ISNULL(d.SValue, 0) > 0
      THEN ISNULL(d.SValue, 0) - ISNULL(d.DisVal, 0)
    ELSE (ISNULL(d.Qty, 1) * ISNULL(d.SPrice, 0)) - ISNULL(d.DisVal, 0)
  END
`;


// Campaign redemptions are durable invoice-level evidence, not a user-editable note.
// Old installations without the additive campaign migration have no December redemptions.
async function decemberTargetExclusion(db: Awaited<ReturnType<typeof getPool>>): Promise<string> {
  const probe = await db.request().query("SELECT CASE WHEN OBJECT_ID(N'dbo.CutOfferRedemption',N'U') IS NOT NULL AND OBJECT_ID(N'dbo.CutOfferCampaign',N'U') IS NOT NULL THEN 1 ELSE 0 END AS present");
  if (probe.recordset[0]?.present !== 1) return '';
  return `AND NOT EXISTS (
    SELECT 1 FROM dbo.CutOfferRedemption r
    JOIN dbo.CutOfferCampaign c ON c.TenantId=r.TenantId AND c.CampaignId=r.CampaignId
    JOIN dbo.Location loc ON loc.TenantId=r.TenantId AND loc.LegacyBranchId=h.BranchID
    WHERE r.InvoiceId=h.invID AND r.ClientId=h.ClientID AND c.Code='DECEMBER_EXAM_2026'
  )`;
}

export interface EmployeeNetServiceSalesRow {
  empId: number;
  empName: string;
  /** Official KPI: actualInvoiceRevenue after line + header discount allocation. */
  netSalesAfterDiscount: number;
  grossServiceRevenue: number;
  allocatedInvoiceDiscount: number;
  serviceCount: number;
  invoiceCount: number;
}

/**
 * Target sales core for an inclusive date range, scoped to one invoice branch (Phase 1L).
 *
 * Same allocation as /admin/reports/employee-services, except package (required)
 * lines marked by [groomPackage] Notes2/Notes are excluded from the KPI —
 * intentional divergence; employee-services still shows full package revenue.
 *
 * Uses allocateEmployeeInvoiceRevenue so NetSalesAfterDiscount === actualInvoiceRevenue
 * on the filtered input.
 */
export async function getEmployeesNetServiceSalesByDateRange(
  fromDate: string,
  toDate: string,
  branchId: number,
  empIds?: number[] | null,
): Promise<EmployeeNetServiceSalesRow[]> {
  assertValidWorkDate(fromDate);
  assertValidWorkDate(toDate);
  if (fromDate > toDate) {
    throw new Error('fromDate يجب أن يكون قبل أو يساوي toDate');
  }
  if (!Number.isInteger(branchId) || branchId <= 0) {
    throw new Error('branchId مطلوب لمبيعات التارجت (Phase 1L)');
  }

  const filterEmpIds =
    empIds != null && empIds.length > 0
      ? [...new Set(empIds.filter((id) => Number.isInteger(id) && id > 0))]
      : null;

  const db = await getPool();
  const excludeDecember = await decemberTargetExclusion(db);

  const headersResult = await db.request()
    .input('fromDate', sql.Date, fromDate)
    .input('toDate', sql.Date, toDate)
    .input('branchId', sql.Int, branchId)
    .query(`
      SELECT
        h.invID,
        h.invType,
        h.SubTotal,
        h.GrandTotal,
        h.DisVal,
        h.Notes,
        h.Notes2,
        CONVERT(varchar(10),CAST(h.invDate AS date),23) AS WorkDate
      FROM dbo.TblinvServHead h
      WHERE CAST(h.invDate AS date) >= @fromDate
        AND CAST(h.invDate AS date) <= @toDate
        AND h.invType = N'مبيعات'
        AND (CAST(h.invDate AS date)<'2026-12-01' OR (${companyInvoicePredicate('h')}))
        AND h.BranchID = @branchId
        ${excludeDecember}
    `);

  const headers: TargetInvoiceHeader[] = headersResult.recordset.map((row: Record<string, unknown>) => ({
    invID: Number(row.invID),
    invType: String(row.invType),
    subTotal: row.SubTotal != null ? Number(row.SubTotal) : null,
    grandTotal: row.GrandTotal != null ? Number(row.GrandTotal) : null,
    disVal: row.DisVal != null ? Number(row.DisVal) : null,
    notes: row.Notes != null ? String(row.Notes) : null,
    notes2: row.Notes2 != null ? String(row.Notes2) : null,
    invoiceDate:row.WorkDate!=null?String(row.WorkDate):undefined,
  }));

  if (headers.length === 0) {
    return [];
  }

  const detailsResult = await db.request()
    .input('fromDate', sql.Date, fromDate)
    .input('toDate', sql.Date, toDate)
    .input('branchId', sql.Int, branchId)
    .query(`
      SELECT
        d.ID AS detailId,
        d.invID,
        d.invType,
        d.EmpID AS empId,
        ISNULL(e.EmpName, N'') AS empName,
        d.ProID AS proId,
        d.Qty AS qty,
        d.SPrice AS unitPrice,
        d.DisVal AS discountValue,
        d.SValue AS sValue,
        (${EMPLOYEE_TARGET_LINE_TOTAL_SQL}) AS lineTotal
      FROM dbo.TblinvServDetail d
      INNER JOIN dbo.TblinvServHead h
        ON h.invID = d.invID
       AND h.invType = d.invType
      LEFT JOIN dbo.TblEmp e ON e.EmpID = d.EmpID
       AND e.TenantId IN (SELECT tloc.TenantId FROM dbo.Location tloc WHERE tloc.LegacyBranchId = @branchId)
      WHERE CAST(h.invDate AS date) >= @fromDate
        AND CAST(h.invDate AS date) <= @toDate
        AND h.invType = N'مبيعات'
        AND (CAST(h.invDate AS date)<'2026-12-01' OR (${companyInvoicePredicate('h')}))
        AND h.BranchID = @branchId
        ${excludeDecember}
        AND d.EmpID IS NOT NULL
        AND d.ProID IS NOT NULL
    `);

  const detailLines: DetailLineForAllocation[] = detailsResult.recordset.map((row: Record<string, unknown>) => ({
    detailId: Number(row.detailId),
    invID: Number(row.invID),
    invType: String(row.invType),
    empId: Number(row.empId),
    empName: String(row.empName ?? ''),
    proId: Number(row.proId),
    qty: row.qty != null ? Number(row.qty) : null,
    unitPrice: row.unitPrice != null ? Number(row.unitPrice) : null,
    discountValue: row.discountValue != null ? Number(row.discountValue) : null,
    sValue: row.sValue != null ? Number(row.sValue) : null,
    lineTotal: row.lineTotal != null ? Number(row.lineTotal) : null,
  }));

  const filtered = applyCutPassTargetValues(
    excludePackageRevenueFromTargetAllocation(headers, detailLines),
    await readCutPassTargetRows(db, { fromDate, toDate, branchId }),
  );
  const allocation = allocateEmployeeInvoiceRevenue(filtered.headers, filtered.detailLines,{legacyRounding:toDate<'2026-12-01'});

  let rows = allocation.employeeTotals.map((emp) => ({
    empId: emp.employeeId,
    empName: emp.employeeName,
    netSalesAfterDiscount: roundMoney(emp.actualInvoiceRevenue),
    grossServiceRevenue: roundMoney(emp.grossServiceRevenue),
    allocatedInvoiceDiscount: roundMoney(emp.allocatedInvoiceDiscount),
    serviceCount: emp.serviceCount,
    invoiceCount: emp.invoiceCount,
  }));

  if (filterEmpIds) {
    const allow = new Set(filterEmpIds);
    rows = rows.filter((r) => allow.has(r.empId));
  }

  return rows.sort((a, b) => a.empName.localeCompare(b.empName, 'ar'));
}

/**
 * Single work-date wrapper (inclusive) — same branch-scoped sales core.
 */
export async function getEmployeesNetServiceSalesByDate(
  workDate: string,
  branchId: number,
  empIds?: number[] | null,
): Promise<EmployeeNetServiceSalesRow[]> {
  return getEmployeesNetServiceSalesByDateRange(workDate, workDate, branchId, empIds);
}

export interface EmployeeDailyNetServiceSalesRow {
  date: string;
  empId: number;
  netSalesAfterDiscount: number;
}

/**
 * Per-calendar-day allocated sales for one employee (same allocation as daily targets).
 * One invoice query for the range — no per-day N+1.
 */
export async function getEmployeeDailyNetServiceSalesMap(
  fromDate: string,
  toDate: string,
  branchId: number,
  empId: number,
): Promise<Map<string, number>> {
  assertValidWorkDate(fromDate);
  assertValidWorkDate(toDate);
  if (fromDate > toDate) {
    throw new Error('fromDate يجب أن يكون قبل أو يساوي toDate');
  }
  if (!Number.isInteger(branchId) || branchId <= 0) {
    throw new Error('branchId مطلوب لمبيعات التارجت (Phase 1L)');
  }
  if (!Number.isInteger(empId) || empId <= 0) {
    throw new Error('empId غير صالح');
  }

  const db = await getPool();
  const excludeDecember = await decemberTargetExclusion(db);

  const headersResult = await db.request()
    .input('fromDate', sql.Date, fromDate)
    .input('toDate', sql.Date, toDate)
    .input('branchId', sql.Int, branchId)
    .query(`
      SELECT
        h.invID,
        h.invType,
        h.SubTotal,
        h.GrandTotal,
        h.DisVal,
        h.Notes,
        h.Notes2,
        CONVERT(varchar(10), CAST(h.invDate AS date), 23) AS WorkDate
      FROM dbo.TblinvServHead h
      WHERE CAST(h.invDate AS date) >= @fromDate
        AND CAST(h.invDate AS date) <= @toDate
        AND h.invType = N'مبيعات'
        AND (CAST(h.invDate AS date)<'2026-12-01' OR (${companyInvoicePredicate('h')}))
        AND h.BranchID = @branchId
        ${excludeDecember}
    `);

  const invDateByKey = new Map<string, string>();
  const headers: TargetInvoiceHeader[] = headersResult.recordset.map((row: Record<string, unknown>) => {
    const invID = Number(row.invID);
    const invType = String(row.invType);
    invDateByKey.set(`${invType}-${invID}`, String(row.WorkDate));
    return {
      invID,
      invType,
      subTotal: row.SubTotal != null ? Number(row.SubTotal) : null,
      grandTotal: row.GrandTotal != null ? Number(row.GrandTotal) : null,
      disVal: row.DisVal != null ? Number(row.DisVal) : null,
      notes: row.Notes != null ? String(row.Notes) : null,
      notes2: row.Notes2 != null ? String(row.Notes2) : null,
    invoiceDate:row.WorkDate!=null?String(row.WorkDate):undefined,
    };
  });

  const byDate = new Map<string, number>();
  if (headers.length === 0) return byDate;

  const detailsResult = await db.request()
    .input('fromDate', sql.Date, fromDate)
    .input('toDate', sql.Date, toDate)
    .input('branchId', sql.Int, branchId)
    .query(`
      SELECT
        d.ID AS detailId,
        d.invID,
        d.invType,
        d.EmpID AS empId,
        ISNULL(e.EmpName, N'') AS empName,
        d.ProID AS proId,
        d.Qty AS qty,
        d.SPrice AS unitPrice,
        d.DisVal AS discountValue,
        d.SValue AS sValue,
        (${EMPLOYEE_TARGET_LINE_TOTAL_SQL}) AS lineTotal
      FROM dbo.TblinvServDetail d
      INNER JOIN dbo.TblinvServHead h
        ON h.invID = d.invID
       AND h.invType = d.invType
      LEFT JOIN dbo.TblEmp e ON e.EmpID = d.EmpID
       AND e.TenantId IN (SELECT tloc.TenantId FROM dbo.Location tloc WHERE tloc.LegacyBranchId = @branchId)
      WHERE CAST(h.invDate AS date) >= @fromDate
        AND CAST(h.invDate AS date) <= @toDate
        AND h.invType = N'مبيعات'
        AND (CAST(h.invDate AS date)<'2026-12-01' OR (${companyInvoicePredicate('h')}))
        AND h.BranchID = @branchId
        ${excludeDecember}
        AND d.EmpID IS NOT NULL
        AND d.ProID IS NOT NULL
    `);

  const detailLines: DetailLineForAllocation[] = detailsResult.recordset.map((row: Record<string, unknown>) => ({
    detailId: Number(row.detailId),
    invID: Number(row.invID),
    invType: String(row.invType),
    empId: Number(row.empId),
    empName: String(row.empName ?? ''),
    proId: Number(row.proId),
    qty: row.qty != null ? Number(row.qty) : null,
    unitPrice: row.unitPrice != null ? Number(row.unitPrice) : null,
    discountValue: row.discountValue != null ? Number(row.discountValue) : null,
    sValue: row.sValue != null ? Number(row.sValue) : null,
    lineTotal: row.lineTotal != null ? Number(row.lineTotal) : null,
  }));

  const filtered = applyCutPassTargetValues(
    excludePackageRevenueFromTargetAllocation(headers, detailLines),
    await readCutPassTargetRows(db, { fromDate, toDate, branchId }),
  );
  const allocation = allocateEmployeeInvoiceRevenue(filtered.headers, filtered.detailLines,{legacyRounding:toDate<'2026-12-01'});
  for (const line of allocation.allocatedLines) {
    if (line.empId !== empId) continue;
    const date = invDateByKey.get(`${line.invType}-${line.invID}`);
    if (!date) continue;
    const prev = byDate.get(date) ?? 0;
    byDate.set(date, roundMoney(prev + line.actualInvoiceRevenue));
  }

  return byDate;
}

export async function getEmployeeNetServiceSalesByDate(
  empId: number,
  workDate: string,
  branchId: number,
): Promise<EmployeeNetServiceSalesRow> {
  if (!Number.isInteger(empId) || empId <= 0) {
    throw new Error('empId غير صالح');
  }

  const rows = await getEmployeesNetServiceSalesByDate(workDate, branchId, [empId]);
  if (rows.length > 0) return rows[0];

  const db = await getPool();
  const nameRes = await db.request()
    .input('empId', sql.Int, empId)
    .input('branchId', sql.Int, branchId)
    .query(`SELECT TOP 1 EmpName FROM dbo.TblEmp WHERE EmpID = @empId AND TenantId IN (SELECT tloc.TenantId FROM dbo.Location tloc WHERE tloc.LegacyBranchId = @branchId)`);

  return {
    empId,
    empName: nameRes.recordset[0]?.EmpName != null ? String(nameRes.recordset[0].EmpName) : `Emp#${empId}`,
    netSalesAfterDiscount: 0,
    grossServiceRevenue: 0,
    allocatedInvoiceDiscount: 0,
    serviceCount: 0,
    invoiceCount: 0,
  };
}

export interface EmployeeDayServiceCounts {
  empId: number;
  empName: string;
  /** All service lines for the day. */
  totalCount: number;
  /** شعر + دقن + شعر ودقن (barber bucket). */
  basicCount: number;
  otherCount: number;
  hairCount: number;
  hairBeardCount: number;
  beardCount: number;
}

/**
 * Per-employee service line counts for a work date (barber vs other).
 * Same مبيعات scope as getEmployeesNetServiceSalesByDate.
 */
export async function getEmployeesServiceCountsByDate(
  workDate: string,
  empIds: number[] | null | undefined,
  tenantId: string,
): Promise<EmployeeDayServiceCounts[]> {
  assertValidWorkDate(workDate);

  const filterEmpIds =
    empIds != null && empIds.length > 0
      ? [...new Set(empIds.filter((id) => Number.isInteger(id) && id > 0))]
      : null;

  const db = await getPool();
  const detailsResult = await db.request()
    .input('fromDate', sql.Date, workDate)
    .input('toDate', sql.Date, workDate)
    .input('tenantId', sql.UniqueIdentifier, requireHrTenantId(tenantId, 'getEmployeesServiceCountsByDate'))
    .query(`
      SELECT
        d.EmpID AS empId,
        ISNULL(e.EmpName, N'') AS empName,
        d.ProID AS proId,
        ISNULL(p.ProName, N'') AS serviceName,
        ISNULL(p.ProNameAr, N'') AS serviceNameAr
      FROM dbo.TblinvServDetail d
      INNER JOIN dbo.TblinvServHead h
        ON h.invID = d.invID
       AND h.invType = d.invType
      INNER JOIN dbo.TblEmp e ON e.EmpID = d.EmpID AND e.TenantId = @tenantId
      LEFT JOIN dbo.TblPro p ON p.ProID = d.ProID
      WHERE CAST(h.invDate AS date) >= @fromDate
        AND CAST(h.invDate AS date) <= @toDate
        AND h.invType = N'مبيعات'
        AND (CAST(h.invDate AS date)<'2026-12-01' OR (${companyInvoicePredicate('h')}))
        AND d.EmpID IS NOT NULL
        AND d.ProID IS NOT NULL
    `);

  let lines = detailsResult.recordset.map((row: Record<string, unknown>) => ({
    empId: Number(row.empId),
    empName: String(row.empName ?? ''),
    proId: Number(row.proId),
    serviceName: String(row.serviceName ?? ''),
    serviceNameAr: String(row.serviceNameAr ?? ''),
  }));

  if (filterEmpIds) {
    const allow = new Set(filterEmpIds);
    lines = lines.filter((l) => allow.has(l.empId));
  }

  const catalog = await resolveTenantServiceCatalog(tenantId);
  return aggregateEmployeeServiceBreakdown(lines, catalog).map((row) => {
    const basicCount = row.hairCount + row.hairBeardCount + row.beardCount;
    return {
      empId: row.employeeId,
      empName: row.employeeName,
      totalCount: basicCount + row.otherCount,
      basicCount,
      otherCount: row.otherCount,
      hairCount: row.hairCount,
      hairBeardCount: row.hairBeardCount,
      beardCount: row.beardCount,
    };
  });
}
