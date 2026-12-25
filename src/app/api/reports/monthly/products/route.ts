import { productTargetFeatureScope } from '@/lib/sales/productTargetReleasePolicy';
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess, type AuthResult } from '@/lib/api-auth';
import { getPool, sql } from '@/lib/db';
import { isReportBranchScope, resolveReportBranchScope } from '@/lib/branch';
import { getMonthDateRange, parseMonthYearParams, validateMonthYear } from '@/lib/reportMonthUtils';
import { buildProductDashboardAvailability, buildVerifiedProductTargets, type ProductQuantityRanking } from '@/lib/reports/productDashboardAvailability';
import { readProductClaimDashboard } from '@/lib/reports/productClaimDashboard';
import { productTargetDashboardReadSql } from '@/lib/reports/productTargetDashboardReadSql';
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
    const dashboard = buildProductDashboardAvailability(summary[0].invoiceCount, detail?.[0], ranking);
    const target = expectedBranchId === String(scope.branchId)
      ? await readOptionalTargets(db, auth, scope.branchId, startDate, endDate, summary[0]) : undefined;
    return NextResponse.json({
      branchId: scope.branchId, branchName: scope.branchName,
      invoiceCount: summary[0].invoiceCount, total: summary[0].total, invoices, page, pageSize: PAGE_SIZE,
      dashboard: target ? { ...dashboard, target } : dashboard,
    }, { headers });
  } catch (error) {
    console.error('[reports/monthly/products]', error);
    return NextResponse.json({ error: 'تعذر تحميل تقرير المنتجات' }, { status: 500, headers });
  }
}

async function readOptionalTargets(
  db: Awaited<ReturnType<typeof getPool>>, auth: AuthResult, branchId: number,
  startDate: string, endDate: string, summary: { invoiceCount: number; total: number },
) {
  const claimRead=process.env.PRODUCT_TARGET_CLAIM_DASHBOARD_READ_ENABLED==='true'||process.env.PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED==='true';
  if (!productTargetFeatureScope({tenantId:auth.tenantId,branchId}) || process.env.PRODUCT_TARGET_DASHBOARD_READ_ENABLED !== 'true' || (!summary.invoiceCount&&!claimRead)
    || auth.activeBranchId !== branchId || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(auth.tenantId)) return;
  try {
    const hr = await requirePageAccess('/admin/hr');
    if (!isAuthResult(hr) || hr.userId !== auth.userId || hr.activeBranchId !== branchId
      || hr.tenantId.toLowerCase() !== auth.tenantId.toLowerCase()) return;
    if(claimRead){
      const tx=new sql.Transaction(db);
      try{
        await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
        const proof=await readProductClaimDashboard(tx,{tenantId:auth.tenantId,branchId,actorUserId:auth.userId},startDate,endDate,summary);
        await tx.commit();return proof;
      }catch{
        try{await tx.rollback();}catch{/* already rolled back */}
        // Never fall back to the old same-month allocation interpretation when
        // claim semantics are present but cannot be proved.
        const result=await db.request().input('branchId',sql.Int,branchId).input('tenantId',sql.UniqueIdentifier,auth.tenantId)
          .input('startDate',sql.Date,startDate).input('endDate',sql.Date,endDate).query(productTargetDashboardReadSql(false));
        const sets=result.recordsets as unknown as [{cohortCount:number;cohortNetMinor:unknown}[],{sellerName:unknown;invoiceCount:unknown;netMinor:unknown;earnedMinor:unknown;knownCostCount?:unknown;cogsMinor?:unknown}[]];
        return buildVerifiedProductTargets(summary,sets[0]?.[0],sets[1]);
      }
    }
    const query = (paid: boolean) => db.request().input('branchId', sql.Int, branchId)
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .input('startDate', sql.Date, startDate).input('endDate', sql.Date, endDate)
      .query(productTargetDashboardReadSql(paid));
    const { recordsets } = process.env.PRODUCT_TARGET_DASHBOARD_ALLOCATIONS_ENABLED === 'true'
      ? await query(true).catch(() => query(false)) : await query(false);
    const [cohort, sellers, allocation] = recordsets as unknown as [
      { cohortCount: number; cohortNetMinor: unknown }[],
      { sellerName: unknown; invoiceCount: unknown; netMinor: unknown; earnedMinor: unknown; knownCostCount?:unknown;cogsMinor?:unknown }[],
      { underReview: unknown; paidMinor: unknown }[],
    ];
    return buildVerifiedProductTargets(summary, cohort?.[0], sellers, allocation?.[0]);
  } catch {
    // Missing/partial optional schema or failed proof never hides invoice sales
    // and does not expose SQL or personal details.
    return undefined;
  }
}
