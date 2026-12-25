import type { FinancialReportClassificationPayload } from '@/lib/types/financial-report-classification';
import type { MonthlyReportMetrics, MonthlyBusinessReport } from '@/lib/types/monthly-report';
import { roundMoney } from '@/lib/reportMonthUtils';

/** Use the existing accounting classifier only, not treasury cash net.
 * Missing, unreconciled or unclassified movements cannot support an estimate.
 * This does not change the established partner-accounting policies.
 */
export function classifiedMonthlyProfit(payload: Partial<FinancialReportClassificationPayload>, headerNet: number | null): MonthlyReportMetrics['classifiedProfit'] {
  const t = payload.classifiedTotals;
  if (!payload.classificationEnabled || !t || !Array.isArray(payload.classificationBreakdown) ||
      headerNet == null || !Number.isFinite(headerNet) || roundMoney(headerNet) !== t.salesRevenue) return null;
  // Signed or zero-valued unknown transactions remain unknown even if their amount nets to zero.
  if (payload.classificationBreakdown.some(item =>
    !Number.isSafeInteger(item.transactionCount) || item.transactionCount < 0 ||
    !Number.isFinite(item.amount) ||
    ((item.bucket === 'uncategorizedCashIn' || item.bucket === 'uncategorizedCashOut') &&
      (item.transactionCount > 0 || item.amount !== 0)))) return null;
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
