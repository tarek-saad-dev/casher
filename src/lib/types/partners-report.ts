import type { PartnerEmployeeEntitlement } from '@/lib/reports/partnerEmployeeEntitlement';
import type { FinancialReportClassificationPayload } from '@/lib/types/financial-report-classification';

export interface PartnersExpenseCategoryTransaction {
  id: number;
  categoryId: number | null;
  categoryName: string;
  date: string;
  time: string | null;
  notes: string | null;
  paymentMethod: string | null;
  amount: number;
}

export interface PartnersMonthlyReportCore {
  period: {
    year: number;
    month: number;
    startDate: string;
    endDate: string;
  };

  /** Effective branch partner shares (Phase 1E) — source of truth for distribution %s. */
  partners: Array<{
    name: string;
    percentage: number;
    partnerCode: string;
  }>;

  summary: {
    totalRevenue: number;
    totalExpenses: number;
    operatingExpenses: number;
    excludedEmployeeSettlementExpenses: number;
    totalEmployeeAdvances: number;
    advancesIncludedInExpenses: boolean;
    operatingNet: number;
    operatingNetExplanation: string;
    /** «إيراد آخر للمحل» CashMoves (EmpID NULL) — included once in legacy totalRevenue/operatingNet. */
    storeOtherBusinessIncome?: number;
  };

  revenueDetails: Array<{
    employeeId: number | null;
    employeeName: string;
    serviceRevenue: number;
    productRevenue?: number;
    totalRevenue: number;
    transactionCount?: number;
    invoiceCount?: number;
    percentage: number;
  }>;

  expensesByCategory: Array<{
    categoryId: number | null;
    categoryName: string;
    transactionCount: number;
    totalAmount: number;
    percentage: number;
  }>;

  employeeAdvances: Array<{
    employeeId: number;
    employeeName: string;
    transactionCount?: number;
    totalAdvance: number;
    percentage: number;
    riskStatus?: {
      level: string;
      label: string;
    };
  }>;

  employeeSummary: Array<{
    employeeId: number;
    employeeName: string;
    isServiceWorker: boolean;
    shopRevenue: number | null;
    paidSalaryAndAdvances: number;
    hasSpecialAccounting?: boolean;
    // Breakdown sourced from the HR employee ledger (TblEmpLedgerEntry) for the month.
    ledgerSalary: number;
    ledgerTarget: number;
    salaryAndTarget: number;
    /** Separate explanatory calculation; legacy profit/distribution remain unchanged. */
    entitlement?: PartnerEmployeeEntitlement;
    /** Pre-Dec CUT historical display, distinct from net entitlement. */
    historicalSalaryAndTarget?: number;
    moneyTaken: number;
    /** Gross advance cash debits this month (unchanged by settlements). */
    advanceDebits: number;
    /** Incoming inter-branch settlement credits. */
    settlementCredits: number;
    /** Outgoing inter-branch settlement debits. */
    settlementDebits: number;
    /** Remaining uncovered debt after dues, funding, and settlements. */
    advanceExcess: number;
  }>;

  employeeSummaryTotals: {
    totalShopRevenue: number;
    totalPaidSalaryAndAdvances: number;
    totalSalaryAndTarget?: number;
    totalEntitlementDeductions?: number | null;
    totalNetEntitlement?: number | null;
    historicalTotalSalaryAndTarget?: number;
    totalAdvanceExcess?: number;
  };

  metadata: {
    generatedAt: string;
  };
}

export type PartnersMonthlyReportResponse = PartnersMonthlyReportCore &
  Partial<FinancialReportClassificationPayload> & {
    classifiedPartnerSplit?: {
      cleanNetProfit: number;
      legacyOperatingNet: number;
      explanation: string;
    };
    /**
     * Management fee resolved for this period: a configured, effective-dated period when one covers
     * the month, otherwise the rule the code ships with. The settlement screen must use this and not
     * the rule, so the fee it deducts is the fee the report was built with.
     */
    managementFeePercent?: number;
    managementFeeSource?: 'configured' | 'rule';
  };
