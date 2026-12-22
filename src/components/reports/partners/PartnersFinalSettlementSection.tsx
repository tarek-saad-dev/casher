'use client';

import { useMemo } from 'react';
import MonthlyFinancialEquations from '@/components/reports/MonthlyFinancialEquations';
import { calculateMonthlyFinancialEquations, getPartnersManagementFeePercent } from '@/lib/reports/monthlyFinancialEquations';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import { calcRemainingAfterEmployees } from './PartnersEmployeeFlowSection';
import { calcOperatingNet } from './PartnersOperatingNetFlowSection';
import { partnersEmployeePaidTotal } from './partnersReportUtils';

interface PartnersFinalSettlementSectionProps {
  year: number;
  month: number;
  totals: PartnersMonthlyReportResponse['employeeSummaryTotals'];
  /** Effective branch partner shares from the API response (Phase 1E). */
  partners: PartnersMonthlyReportResponse['partners'];
  filteredOperatingExpenses: number;
  /** Profit store income — used only for legacy operatingNet path (classified already includes it). */
  storeOtherBusinessIncome?: number;
  loading: boolean;
  classifiedOperatingNet?: number | null;
  legacyOperatingNet?: number | null;
  /** Fee resolved by the API for this period; the rule answers when it is absent. */
  managementFeePercent?: number;
}

export default function PartnersFinalSettlementSection({
  year,
  month,
  totals,
  partners,
  filteredOperatingExpenses,
  storeOtherBusinessIncome = 0,
  loading,
  classifiedOperatingNet,
  managementFeePercent,
}: PartnersFinalSettlementSectionProps) {
  const remainingAfterEmployees = calcRemainingAfterEmployees(
    totals.totalShopRevenue,
    partnersEmployeePaidTotal(totals),
    storeOtherBusinessIncome,
  );
  const operatingNet = calcOperatingNet(remainingAfterEmployees, filteredOperatingExpenses);
  // Classified cleanNetProfit already includes otherBusinessIncome once — do not add again.
  const baseAmount = classifiedOperatingNet ?? operatingNet;

  const result = useMemo(
    () =>
      partners.length > 0
        ? calculateMonthlyFinancialEquations({
            year,
            month,
            baseAmount,
            mode: 'partners',
            partners,
            baseAmountAlreadyNetOfEmployees: classifiedOperatingNet == null,
            baseAmountAlreadyNetOfOperatingExpenses: classifiedOperatingNet != null,
            managementFeePercent,
          })
        : null,
    [year, month, baseAmount, classifiedOperatingNet, partners, managementFeePercent]
  );

  if (!result) {
    return null;
  }

  const feePercent = managementFeePercent ?? getPartnersManagementFeePercent(year, month);

  return (
    <MonthlyFinancialEquations
      result={result}
      title="التسوية والتوزيع النهائي للشركاء"
      subtitle={
        classifiedOperatingNet != null
          ? `خصم نسبة إدارة ${feePercent}% من صافي الربح النظيف ثم التوزيع على الشركاء`
          : `خصم نسبة إدارة ${feePercent}% من صافي التشغيل ثم التوزيع على الشركاء`
      }
      baseAmountLabel={
        classifiedOperatingNet != null ? 'صافي الربح النظيف' : 'صافي التشغيل المستخدم كبداية'
      }
      distributableLabel="المبلغ النهائي القابل للتوزيع"
      lossDistributableLabel="خسارة قابلة للتوزيع"
      variant="partners"
      loading={loading}
    />
  );
}
