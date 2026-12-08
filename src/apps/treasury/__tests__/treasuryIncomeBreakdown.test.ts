import { describe, expect, it } from 'vitest';
import { buildTreasuryIncomeBreakdown, classifyTreasuryIncome, type TreasuryIncomeGroup } from '@/lib/treasury/incomeBreakdown';

const base: TreasuryIncomeGroup = {
  Inflow: 100, InvoiceType: 'ايرادات', CategoryName: null, PayrollIncome: false,
  EmployeeTxnKind: null, LineCount: null, AssignedLines: null,
};
const row = (patch: Partial<TreasuryIncomeGroup>): TreasuryIncomeGroup => ({ ...base, ...patch });

describe('treasury period income details', () => {
  it.each([
    [row({ InvoiceType: 'مبيعات', LineCount: 2, AssignedLines: 2 }), 'services'],
    [row({ InvoiceType: 'مبيعات', LineCount: 2, AssignedLines: 0 }), 'retail'],
    [row({ InvoiceType: 'مبيعات', LineCount: 2, AssignedLines: 1 }), 'mixedSales'],
    [row({ InvoiceType: 'مبيعات بالكارت', LineCount: 0 }), 'mixedSales'],
    [row({ PayrollIncome: true }), 'employeeIncome'],
    [row({ EmployeeTxnKind: 'revenue' }), 'employeeIncome'],
    [row({ CategoryName: 'تمويل من موظف' }), 'employeeIncome'],
    [row({ CategoryName: 'تحويل تسوية مستحقات موظف', EmployeeTxnKind: 'revenue' }), 'settlements'],
    [row({ CategoryName: 'ترحيل راتب' }), 'settlements'],
    [row({ CategoryName: 'رد سلفة' }), 'settlements'],
    [row({ CategoryName: 'تحويل بين طرق الدفع' }), 'transfers'],
    [row({ CategoryName: 'إيراد آخر' }), 'other'],
  ] as const)('assigns each incoming group to exactly one bucket', (group, expected) => {
    expect(classifyTreasuryIncome(group)).toBe(expected);
  });

  it('reconciles signed incoming values, ignoring outflow-only groups', () => {
    const rows = [
      row({ Inflow: 180.25, InvoiceType: 'مبيعات', LineCount: 1, AssignedLines: 1 }),
      row({ Inflow: 20.5, InvoiceType: 'مبيعات', LineCount: 1, AssignedLines: 0 }),
      row({ Inflow: 40, InvoiceType: 'مبيعات', LineCount: 2, AssignedLines: 1 }),
      row({ Inflow: 10, PayrollIncome: true }),
      row({ Inflow: 2.25, CategoryName: 'تسوية' }),
      row({ Inflow: 5, CategoryName: 'تحويل' }),
      row({ Inflow: 7 }),
      row({ Inflow: -1, CategoryName: 'تمويل من موظف' }),
      row({ Inflow: 0, CategoryName: 'ترحيل' }),
      row({ Inflow: null }),
    ];
    const breakdown = buildTreasuryIncomeBreakdown(rows);
    expect(breakdown).toEqual({ services: 180.25, retail: 20.5, mixedSales: 40, employeeIncome: 9, settlements: 2.25, transfers: 5, other: 7 });
    expect(Object.values(breakdown).reduce((a, b) => a + b, 0)).toBeCloseTo(rows.reduce((a, b) => a + (b.Inflow ?? 0), 0), 2);
  });

  it('returns zeros for an empty period', () => {
    expect(Object.values(buildTreasuryIncomeBreakdown([]))).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});
