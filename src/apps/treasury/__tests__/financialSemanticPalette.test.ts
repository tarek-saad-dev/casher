import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const paths = [
  "src/app/admin/reports/partners-overrides/page.tsx",
  "src/app/income/new/page.tsx",
  "src/components/treasury/PastDateIncomeModal.tsx",
  "src/components/treasury/PastDateTransferModal.tsx",
  "src/components/treasury/PaymentMethodDetailsModal.tsx",
  "src/components/treasury/PaymentTransferModal.tsx",
  "src/components/treasury/ShiftCloseReconPanel.tsx",
  "src/components/treasury/TreasuryClosePanel.tsx",
  "src/components/reports/expenses/EmployeeAdvanceCard.tsx",
  "src/components/reports/expenses/SmartExpenseCategoryPicker.tsx",
  "src/components/reports/partners/FinancialEquationSection.tsx",
  "src/app/treasury/period-summary/page.tsx",
  "src/app/expenses/fixed/page.tsx",
  "src/app/expenses/salaries/page.tsx",
  "src/app/treasury/summary/page.tsx",
  "src/app/treasury/movement/page.tsx",
  "src/app/treasury/shift-close/page.tsx",
  "src/components/reports/expenses/EditExpenseCategoryDialog.tsx",
  "src/components/reports/expenses/ExpenseCategoryBreakdown.tsx",
  "src/components/reports/expenses/ExpenseDailyTrend.tsx",
  "src/components/reports/expenses/ExpensesKpiCards.tsx",
  "src/components/reports/monthly/PartnerDistribution.tsx",
  "src/components/reports/monthly/RevenueExpensesChart.tsx",
  "src/components/reports/monthly/SummaryCards.tsx",
  "src/components/expenses/EditExpenseModal.tsx",
  "src/components/expenses/ExpenseCategoryPicker.tsx"
];

describe('financial screen semantic palette', () => {
  it('uses semantic colors on migrated screens without changing print-specific styles', () => {
    for (const path of paths) {
      const source = readFileSync(join(process.cwd(), path), 'utf8');
      const screen = source.replace(/(?<![\w-])print:[\w/-]+/g, '');
      expect(screen, path).not.toMatch(/(?:bg|text|border|ring|from|via|to|fill|stroke|placeholder|outline)-(?:slate|gray|zinc|neutral|stone|blue|cyan|teal|pink|rose|red|orange|amber|violet|purple|indigo|emerald|green|white|sky|yellow)(?:-\d+|\/\d+|\b)|#[0-9a-f]{6}\b|rgba?\(/i);
    }
  });
  it('keeps solid treasury actions paired with their theme foreground', () => {
    const transfer = readFileSync(join(process.cwd(), 'src/components/treasury/PaymentTransferModal.tsx'), 'utf8');
    expect(transfer).toContain('bg-primary text-primary-foreground');
    const trend = readFileSync(join(process.cwd(), 'src/components/reports/expenses/ExpenseDailyTrend.tsx'), 'utf8');
    expect(trend).toContain('bg-destructive');
  });
});
