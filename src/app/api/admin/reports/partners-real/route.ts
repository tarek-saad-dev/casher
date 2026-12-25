import { serializePartnerReport } from '@/lib/reports/partnerReportAudience';
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { parseMonthYearParams, validateMonthYear } from '@/lib/reportMonthUtils';
import { validatePartnersReportMinimumPeriod, getPartnersReportCurrentMonth, getPartnersReportMaximum, isAfterPartnersReportMaximum, restrictPartnersReportPeriod, PARTNERS_REPORT_UNPUBLISHED_ERROR } from '@/lib/reports/partnersReportPeriod';
import { buildPartnersMonthlyReport } from '@/lib/services/partnersReportService';
import {
  isReportBranchScope,
  parseReportScopeQuery,
  reportScopeMetadata,
  resolvePartnersReportBranchScope,
} from '@/lib/branch';
import { consolidatePartnerEntitlements } from '@/lib/reports/consolidatedPartnerEntitlement';

const PARTNERS_REAL_REPORT_PATH = '/admin/reports/partners-real';

/**
 * GET /api/admin/reports/partners-real?year=2026&month=6&branchId=&scope=all
 * Same shape as partners report, but system/live employee numbers only
 * (no override file, no standing barber −10%).
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requirePageAccess(PARTNERS_REAL_REPORT_PATH);
    if (!isAuthResult(auth)) return auth;

    const url = new URL(req.url);
    const now = new Date();
    const maximum = restrictPartnersReportPeriod(auth) ? getPartnersReportMaximum(now) : undefined;
    const reviewPeriod = maximum ? getPartnersReportCurrentMonth(now) : undefined;
    const { year, month } = parseMonthYearParams(
      url.searchParams.get('year') ?? (reviewPeriod ? String(reviewPeriod.year) : null),
      url.searchParams.get('month') ?? (reviewPeriod ? String(reviewPeriod.month) : null),
      now
    );

    const validationError = validateMonthYear(year, month);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const minimumPeriodError = validatePartnersReportMinimumPeriod(year, month);
    if (minimumPeriodError) {
      return NextResponse.json({ error: minimumPeriodError }, { status: 400 });
    }

    if (maximum && isAfterPartnersReportMaximum(year, month, maximum)) {
      return NextResponse.json({ error: PARTNERS_REPORT_UNPUBLISHED_ERROR, code: 'PARTNER_REPORT_UNPUBLISHED' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
    }

    const { requestedBranchId, requestedAllBranches } = parseReportScopeQuery(url.searchParams);
    const scope = await resolvePartnersReportBranchScope(auth.roles, {
      requestedBranchId,
      requestedAllBranches,
      allowAllBranchesIfPermitted: true,
    });
    if (!isReportBranchScope(scope)) return scope;

    if (scope.mode === 'single') {
      const report = await buildPartnersMonthlyReport(year, month, scope.branchId, {
        numbersMode: 'live',
      });
      return NextResponse.json({ ...serializePartnerReport(report, 'live', auth), scope: reportScopeMetadata(scope) }, { headers: { 'Cache-Control': 'private, no-store' } });
    }

    const perBranch = await Promise.all(
      scope.branches.map(async (b) => ({
        branch: b,
        report: await buildPartnersMonthlyReport(year, month, b.branchId, {
          numbersMode: 'live',
        }),
      })),
    );

    return NextResponse.json({
      scope: reportScopeMetadata(scope),
      branches: perBranch.map((b) => ({
        branchId: b.branch.branchId,
        branchCode: b.branch.branchCode,
        branchName: b.branch.branchName,
        shortName: b.branch.shortName,
        report: serializePartnerReport(b.report, 'live', auth),
      })),
      consolidated: consolidatePartnerEntitlements(perBranch),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/admin/reports/partners-real] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
