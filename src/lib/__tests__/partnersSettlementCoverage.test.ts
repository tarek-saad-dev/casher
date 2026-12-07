import { describe, expect, it, vi } from 'vitest';
import { mapPartnersEmployeeRows, type PartnersReportNumbersMode } from '@/lib/services/partnersReportService';

vi.mock('server-only', () => ({}));

const base = {
  empId: 999,
  empName: 'Employee',
  salaryCredits: 1000,
  targetCredits: 200,
  advanceDebits: 1800,
  payoutDebits: 0,
  fundingCredits: 100,
  settlementCredits: 0,
  settlementDebits: 0,
};

function report(patch: Partial<typeof base>, numbersMode: PartnersReportNumbersMode) {
  const result = mapPartnersEmployeeRows({
    year: 2026,
    month: 12,
    actualRevenueByEmployee: [],
    advanceRows: [],
    employeeJobs: new Map(),
    employeeNames: new Map(),
    ledgerSummaryEmployees: [{ ...base, ...patch }],
    partnerOverrides: {},
    numbersMode,
  });
  return result.employeeSummary[0];
}

describe.each(['controlled', 'live'] as const)('partners %s noncash coverage', (mode) => {
  it.each([
    [0, 0, 500],   // ordinary uncovered advances
    [300, 0, 200], // partial carryover / incoming settlement
    [500, 0, 0],   // full coverage
    [900, 0, 0],   // never creates negative expense
    [500, 200, 200], // partial reversal / outgoing settlement
    [500, 500, 500], // fully reversed
    [0, 500, 500], // outgoing-only is not new salary expense
  ])('net settlement credit %i debit %i leaves advance %i', (credit, debit, expected) => {
    const row = report({ settlementCredits: credit, settlementDebits: debit }, mode);
    expect(row.salaryAndTarget).toBe(1200);
    expect(row.ledgerSalary).toBe(1000);
    expect(row.ledgerTarget).toBe(200);
    expect(row.advanceExcess).toBe(expected);
    expect(row.paidSalaryAndAdvances).toBe(1200 + expected);
    expect(row.moneyTaken).toBe(1800);
    expect(row.shopRevenue).toBeNull();
  });

  it('does not create salary cost from a carried balance withdrawn next month', () => {
    const row = report({
      salaryCredits: 0,
      targetCredits: 0,
      fundingCredits: 0,
      advanceDebits: 0,
      payoutDebits: 750,
      settlementCredits: 750,
    }, mode);
    expect(row.salaryAndTarget).toBe(0);
    expect(row.advanceExcess).toBe(0);
    expect(row.paidSalaryAndAdvances).toBe(0);
    expect(row.moneyTaken).toBe(750);
  });

  it('does not add unused carried balance to current earned payroll', () => {
    const row = report({ advanceDebits: 0, settlementCredits: 750 }, mode);
    expect(row.salaryAndTarget).toBe(1200);
    expect(row.paidSalaryAndAdvances).toBe(1200);
  });
});
