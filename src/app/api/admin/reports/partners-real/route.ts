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
  type ReportBranchRef,
} from '@/lib/branch';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import {consolidatePartnerEntitlements as consolidatePartnerEntitlementsExact} from '@/lib/reports/consolidatedPartnerEntitlement';
import { roundMoney } from '@/lib/reportMonthUtils';

const PARTNERS_REAL_REPORT_PATH = '/admin/reports/partners-real';

/**
 * Consolidate per-branch partner entitlements. Each branch's net is multiplied
 * by that branch's OWN effective shares before summing across branches — never
 * mix a partner % from one branch onto another branch's net.
 */
function consolidatePartnerEntitlements(
  perBranch: Array<{ branch: ReportBranchRef; report: PartnersMonthlyReportResponse }>,
) {
  const net = perBranch.reduce((s, b) => s + b.report.summary.operatingNet, 0);
  const entitlementByCode = new Map<string, { partnerCode: string; name: string; total: number }>();

  for (const { report } of perBranch) {
    const branchNet = report.summary.operatingNet;
    for (const partner of report.partners) {
      const existing = entitlementByCode.get(partner.partnerCode) ?? {
        partnerCode: partner.partnerCode,
        name: partner.name,
        total: 0,
      };
      existing.total = roundMoney(existing.total + branchNet * (partner.percentage / 100));
      entitlementByCode.set(partner.partnerCode, existing);
    }
  }

  return {
    operatingNet: roundMoney(net),
    entitlements: [...entitlementByCode.values()],
  };
}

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
      consolidated: year>2026||(year===2026&&month>=12)?consolidatePartnerEntitlementsExact(perBranch):consolidatePartnerEntitlements(perBranch),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/admin/reports/partners-real] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
