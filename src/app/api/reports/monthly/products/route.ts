import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { getPool, sql } from '@/lib/db';
import { isReportBranchScope, resolveReportBranchScope } from '@/lib/branch';
import { getMonthDateRange, parseMonthYearParams, validateMonthYear } from '@/lib/reportMonthUtils';
import { buildProductDashboardAvailability, type ProductQuantityRanking } from '@/lib/reports/productDashboardAvailability';
import { PRODUCT_REPORT_SQL } from '@/lib/reports/productInvoiceReport';

const headers = { 'Cache-Control': 'private, no-store' };
const PAGE_SIZE = 50;

export async function GET(req: NextRequest) {
  try {
    // The report is a child of the existing manager monthly report; no new access grant.
    const auth = await requirePageAccess('/reports/monthly');
    if (!isAuthResult(auth)) return auth;
    const scope = await resolveReportBranchScope({
      requestedBranchId: null,
      requestedAllBranches: false,
      allowAllBranchesIfPermitted: false,
    });
    if (!isReportBranchScope(scope)) return scope;
    if (scope.mode !== 'single') {
      return NextResponse.json({ error: 'اختر فرعًا لعرض التقرير' }, { status: 403, headers });
    }

    const params = req.nextUrl.searchParams;
    const expectedBranchId = params.get('expectedBranchId');
    if (expectedBranchId !== null && Number(expectedBranchId) !== scope.branchId) {
      return NextResponse.json({ error: 'الفرع اتغير. افتح التقرير من جديد.' }, { status: 409, headers });
    }
    const { year, month } = parseMonthYearParams(params.get('year'), params.get('month'));
    const page = Number(params.get('page') ?? '1');
    const invalid = validateMonthYear(year, month);
    if (invalid || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
      return NextResponse.json({ error: invalid ?? 'رقم الصفحة غير صالح' }, { status: 400, headers });
    }
    const { startDate, endDate } = getMonthDateRange(year, month);
    const db = await getPool();
    // A single materialized cohort keeps the invoice list and its totals consistent.
    // No customer information, refunds, treasury movements, or persistent writes.
    const { recordsets } = await db.request()
      .input('branchId', sql.Int, scope.branchId)
      .input('startDate', sql.Date, startDate)
      .input('endDate', sql.Date, endDate)
      .input('offset', sql.Int, (page - 1) * PAGE_SIZE)
      .input('pageSize', sql.Int, PAGE_SIZE)
      .query(PRODUCT_REPORT_SQL);
    const [summary, invoices, detail, ranking] = recordsets as unknown as [
      { invoiceCount: number; total: number }[],
      { invoiceId: number; invoiceDate: string; amount: number }[],
      { ambiguousInvoiceCount: number; unresolvedLineCount: number; units: number }[],
      ProductQuantityRanking[],
    ];
    return NextResponse.json({
      branchId: scope.branchId, branchName: scope.branchName,
      invoiceCount: summary[0].invoiceCount, total: summary[0].total, invoices, page, pageSize: PAGE_SIZE,
      dashboard: buildProductDashboardAvailability(summary[0].invoiceCount, detail?.[0], ranking),
    }, { headers });
  } catch (error) {
    console.error('[reports/monthly/products]', error);
    return NextResponse.json({ error: 'تعذر تحميل تقرير المنتجات' }, { status: 500, headers });
  }
}
