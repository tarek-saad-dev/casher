import { roundMoney } from '@/lib/reportMonthUtils';
import { calculatePartnerProfitShares } from '@/lib/reports/monthlyFinancialEquations';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import type { ReportBranchRef } from '@/lib/branch';

/** Preserve the pre-fee operating-net basis. Allocate each branch independently. */
export function consolidatePartnerEntitlements(
  perBranch: readonly { branch: ReportBranchRef; report: PartnersMonthlyReportResponse }[],
) {
  const entitlementByCode = new Map<string, { partnerCode: string; name: string; totalMinor: number }>();
  let operatingNetMinor = 0;
  const reviewBranchIds: number[] = [];

  for (const { branch, report } of perBranch) {
    const branchNet = report.summary.operatingNet;
    const branchMinor = Math.round(branchNet * 100);
    if (!Number.isSafeInteger(branchMinor)) throw new Error('Branch operating net exceeds safe currency precision');
    operatingNetMinor += branchMinor;
    if (!Number.isSafeInteger(operatingNetMinor)) throw new Error('Consolidated operating net exceeds safe currency precision');

    const sorted = [...report.partners].sort((a,b) => a.partnerCode < b.partnerCode ? -1 : a.partnerCode > b.partnerCode ? 1 : 0);
    const totalPercent = sorted.reduce((sum, p) => sum + p.percentage, 0);
    const valid = sorted.length > 0 &&
      new Set(sorted.map(p => p.partnerCode)).size === sorted.length &&
      sorted.every(p => !!p.partnerCode && Number.isFinite(p.percentage) &&
        p.percentage > 0 && p.percentage <= 100 && Math.round(p.percentage * 1_000_000) > 0) &&
      Math.abs(totalPercent - 100) <= 0.0001;
    if (!valid) {
      // Preserve the legacy partial figures for malformed/incomplete configurations.
      // Do not normalize a bad percentage set into a valid 100% payout.
      reviewBranchIds.push(branch.branchId);
    }
    const exactShares = valid ? calculatePartnerProfitShares(branchMinor / 100, sorted) : null;
    const minorByCode = exactShares ? new Map(sorted.map((p,index) => [p.partnerCode, Math.round(exactShares[index].profitShare*100)])) : null;

    // Keep the public row order and identity as before; only cents allocation changes.
    for (const partner of report.partners) {
      const existing = entitlementByCode.get(partner.partnerCode) ??
        { partnerCode: partner.partnerCode, name: partner.name, totalMinor: 0 };
      existing.totalMinor += minorByCode ? minorByCode.get(partner.partnerCode)! : Math.round(roundMoney(branchNet * partner.percentage / 100)*100);
      if (!Number.isSafeInteger(existing.totalMinor)) throw new Error('Consolidated partner entitlement exceeds safe currency precision');
      entitlementByCode.set(partner.partnerCode, existing);
    }
  }
  const totalEntitledMinor = [...entitlementByCode.values()].reduce((sum,p) => sum + p.totalMinor,0);
  if (!Number.isSafeInteger(totalEntitledMinor)) throw new Error('Consolidated entitlements exceed safe currency precision');
  const roundingDifference = (operatingNetMinor - totalEntitledMinor) / 100;
  if (!reviewBranchIds.length && roundingDifference !== 0) throw new Error('Consolidated partner entitlements do not reconcile');

  return {
    operatingNet: operatingNetMinor / 100,
    entitlements: [...entitlementByCode.values()].map(({ partnerCode, name, totalMinor }) => ({ partnerCode, name, total: totalMinor / 100 })),
    roundingDifference,
    roundingReviewRequired: reviewBranchIds.length > 0,
    reviewBranchIds,
  };
}
