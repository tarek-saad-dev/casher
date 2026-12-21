import { expect, it } from 'vitest';
import type { TreasuryIncomeGroup } from '../incomeBreakdown';
import { sameProfessionalCashInSnapshot } from '../professionalCashInSnapshot';

const legacy: TreasuryIncomeGroup = {
  Inflow: 10, InvoiceType: 'ايرادات', InvoiceId: null, CategoryId: 4, CategoryName: 'تبس',
  EmployeeId: null, EmployeeName: null, PayrollIncome: 0, EmployeeTxnKind: null, UnnamedMoveId: null,
};

it('accepts proof splits of the identical scoped receipt bucket and exact cents', () => {
  const base = { ...legacy, CashMoveCount: '2', CashMoveIdMin: 10, CashMoveIdMax: 13, CashMoveIdSum: '23' };
  const proof = [
    { ...legacy, Inflow: 5.4, CashMoveCount: 1, CashMoveIdMin: 13, CashMoveIdMax: 13, CashMoveIdSum: 13 },
    { ...legacy, Inflow: 4.6, CashMoveCount: 1, CashMoveIdMin: 10, CashMoveIdMax: 10, CashMoveIdSum: 10,
      ProfessionalCashInKind: 'employee-tips' as const },
  ];
  expect(sameProfessionalCashInSnapshot([base], proof)).toBe(true);
  expect(sameProfessionalCashInSnapshot([base], [proof[0], { ...proof[1], InvoiceId: 30 }])).toBe(false);
  expect(sameProfessionalCashInSnapshot([base], [proof[0], { ...proof[1], CategoryId: 20 }])).toBe(false);
  expect(sameProfessionalCashInSnapshot([base], [{ ...base, CashMoveIdSum: '24' }])).toBe(false);
  expect(sameProfessionalCashInSnapshot([base], [legacy])).toBe(false);
});
