// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import PartnersEmployeesSection, { partnersPaidBridge } from '../PartnersEmployeesSection';
import { formatPartnersCurrency } from '../partnersReportUtils';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';

const totals = {
  totalShopRevenue: 0, totalPaidSalaryAndAdvances: 94467.43, totalSalaryAndTarget: 93312.93,
  totalAdvanceExcess: 1154.5, totalNetEntitlement: 86533.63,
};
const rows = [{
  employeeId: 7, employeeName: 'موظف', isServiceWorker: true, shopRevenue: 0, paidSalaryAndAdvances: 94467.43,
  ledgerSalary: 0, ledgerTarget: 0, salaryAndTarget: 93312.93, moneyTaken: 0, advanceExcess: 1154.5,
  entitlement: { net: 86533.63, basis: 'controlled' as const },
}] as PartnersMonthlyReportResponse['employeeSummary'];

describe('partners paid bridge', () => {
  it('explains the gap between the table total and the card', () => {
    expect(partnersPaidBridge(totals)).toEqual({ deductions: 6779.3, advanceExcess: 1154.5, paid: 94467.43 });
    const text = render(<PartnersEmployeesSection rows={rows} totals={totals} loading={false} />).container.textContent ?? '';
    expect(text).toContain(formatPartnersCurrency(6779.3));
    expect(text).toContain(formatPartnersCurrency(1154.5));
    expect(text).toContain(formatPartnersCurrency(94467.43));
  });
  it('shows nothing extra when the two numbers already match', () => {
    expect(partnersPaidBridge({ ...totals, totalAdvanceExcess: 0, totalSalaryAndTarget: 86533.63, totalPaidSalaryAndAdvances: 86533.63 })).toBeNull();
  });
  it('shows nothing when the entitlement needs review', () => {
    expect(partnersPaidBridge({ ...totals, totalNetEntitlement: null })).toBeNull();
  });
});
