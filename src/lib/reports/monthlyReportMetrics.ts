import type { FinancialReportClassificationPayload } from '@/lib/types/financial-report-classification';
import type { MonthlyReportMetrics, MonthlyBusinessReport } from '@/lib/types/monthly-report';
import { roundMoney } from '@/lib/reportMonthUtils';

/** Use the existing accounting classifier only, not treasury cash net.
 * Missing or unclassified movements cannot certify a distributable amount.
 * This does not change the established partner-accounting policies.
 */
export function classifiedMonthlyProfit(payload: Partial<FinancialReportClassificationPayload>): MonthlyReportMetrics['classifiedProfit'] {
  const t = payload.classifiedTotals;
  if (!payload.classificationEnabled || !t) return null;
  const values = [t.salesRevenue,t.otherBusinessIncome,t.operatingExpense,t.payrollExpenseFromLedger,t.cleanNetProfit,t.uncategorizedCashIn,t.uncategorizedCashOut];
  if (values.some(v => !Number.isFinite(v) || !Number.isSafeInteger(Math.round(v*100))) ||
      t.uncategorizedCashIn !== 0 || t.uncategorizedCashOut !== 0) return null;
  const revenue = roundMoney(t.salesRevenue+t.otherBusinessIncome);
  const expenses = roundMoney(t.operatingExpense+t.payrollExpenseFromLedger);
  const net = roundMoney(t.cleanNetProfit);
  if (roundMoney(revenue-expenses) !== net) return null;
  return { revenue,expenses,net };
}

/** Shared by screen and PDF; old API payloads without explicit evidence must not
 * silently fall back to netProfit/totalExpenses. Zero verified profit is valid.
 */
export function monthlyReportViewMetrics(report: MonthlyBusinessReport | null | undefined) {
  const metrics = report?.reportMetrics;
  return {
    cashMovement: metrics?.cashMovement ?? null,
    classifiedProfit: metrics?.classifiedProfit ?? null,
  };
}
