import { isStaffLayoutUser } from '@/lib/partnerAccess';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';

type Audience = { isSuperAdmin: boolean; roles: string[] };

/**
 * Summary is deliberately allowlisted. The underlying service keeps the full
 * report for formulas and authorized staff-only real-detail reads.
 */
export function serializePartnerReport(report: PartnersMonthlyReportResponse, mode: 'controlled' | 'live', audience: Audience) {
  if (mode === 'live' && (audience.isSuperAdmin || isStaffLayoutUser(audience.roles))) return report;
  return {
    period: report.period,
    partners: report.partners,
    summary: report.summary,
    revenueDetails: report.revenueDetails,
    expensesByCategory: report.expensesByCategory,
    employeeSummary: report.employeeSummary.map(row => ({
      employeeId: row.employeeId,
      employeeName: row.employeeName,
      hasSpecialAccounting: row.hasSpecialAccounting,
      entitlement: { net: row.entitlement?.net ?? null },
      ...(report.employeeSummaryTotals.historicalTotalSalaryAndTarget !== undefined && row.historicalSalaryAndTarget !== undefined
        ? { historicalSalaryAndTarget: row.historicalSalaryAndTarget } : {}),
    })),
    employeeSummaryTotals: {
      totalShopRevenue: report.employeeSummaryTotals.totalShopRevenue,
      totalPaidSalaryAndAdvances: report.employeeSummaryTotals.totalPaidSalaryAndAdvances,
      totalNetEntitlement: report.employeeSummaryTotals.totalNetEntitlement ?? null,
      ...(report.employeeSummaryTotals.historicalTotalSalaryAndTarget !== undefined
        ? { historicalTotalSalaryAndTarget: report.employeeSummaryTotals.historicalTotalSalaryAndTarget } : {}),
    },
    metadata: report.metadata,
    classifiedPartnerSplit: report.classifiedPartnerSplit,
    managementFeePercent: report.managementFeePercent,
    managementFeeSource: report.managementFeeSource,
  };
}
