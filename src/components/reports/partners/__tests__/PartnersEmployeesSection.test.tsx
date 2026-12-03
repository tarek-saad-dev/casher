// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import PartnersEmployeesSection from '../PartnersEmployeesSection';
import { formatPartnersCurrency } from '../partnersReportUtils';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';

const rows: PartnersMonthlyReportResponse['employeeSummary'] = [{
  employeeId: 22, employeeName: 'موظف', isServiceWorker: true, shopRevenue: 0,
  paidSalaryAndAdvances: 6100, ledgerSalary: 5631.68, ledgerTarget: 0,
  salaryAndTarget: 6000, moneyTaken: 100, advanceDebits: 100,
  settlementCredits: 0, settlementDebits: 0, advanceExcess: 100,
}];
const totals = { totalShopRevenue: 0, totalPaidSalaryAndAdvances: 6100, totalSalaryAndTarget: 6000, totalAdvanceExcess: 100 };
describe('partner salary details visibility', () => {
  it('controlled report hides raw breakdown on cards and desktop/print, keeps adjusted total', () => {
    const { container } = render(<PartnersEmployeesSection rows={rows} totals={totals} loading={false} />);
    expect(container.textContent).not.toContain(formatPartnersCurrency(5631.68));
    expect(container.textContent).toContain(formatPartnersCurrency(6000));
    expect(container.textContent).toContain(formatPartnersCurrency(100));
  });
  it('real report retains breakdown on both responsive presentations', () => {
    const { container } = render(<PartnersEmployeesSection rows={rows} totals={totals} loading={false} showSalaryBreakdown />);
    const text = container.textContent ?? '';
    expect(text.split(formatPartnersCurrency(5631.68)).length - 1).toBe(2);
    expect(text).toContain(formatPartnersCurrency(6000));
  });
  it('only the real route opts in and the shared view forwards the option', () => {
    const root = process.cwd();
    expect(readFileSync(root + '/src/app/admin/reports/partners/page.tsx', 'utf8')).not.toContain('showSalaryBreakdown');
    expect(readFileSync(root + '/src/app/admin/reports/partners-real/page.tsx', 'utf8')).toContain('showSalaryBreakdown');
    expect(readFileSync(root + '/src/components/reports/partners/PartnersReportPageView.tsx', 'utf8')).toContain('showSalaryBreakdown={showSalaryBreakdown}');
  });
});
