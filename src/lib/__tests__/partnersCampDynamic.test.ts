import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPartnersEmployeeControlSheet, buildPartnersMonthlyReport } from '@/lib/services/partnersReportService';
import type { PartnersOverridesMap } from '@/lib/reports/partnersEmployeeOverrides';

const cut = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const state = vi.hoisted(() => ({
  branch: { branchId: 3, branchCode: 'CAMP_CAESAR', branchName: 'Camp Caesar' },
  tenantId: '',
  overrides: {} as PartnersOverridesMap,
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/services/employeeServicesReportService', () => ({
  getEmployeeActualInvoiceRevenueByEmployee: async () => [{ employeeId: 11, employeeName: 'Test barber', actualInvoiceRevenue: 10000 }],
  getEmployeeJobById: async () => new Map([[11, 'barber']]),
  getEmployeeNamesById: async () => new Map([[11, 'Test barber']]),
  getEmployeeServicesRevenue: async () => 10000,
  getEmployeeServicesRevenueByEmployee: async () => [],
  isBarberOrServiceWorker: (job: string) => job === 'barber',
}));
vi.mock('@/lib/services/monthlyExpensesReportService', () => ({
  getMonthlyEmployeeAdvances: async () => [],
  getMonthlyExpensesByCategory: async () => ({ categories: [], totalExpenses: 0 }),
}));
vi.mock('@/lib/services/employeeLedgerService', () => ({
  getEmployeeLedgerSummary: async () => ({ employees: [{
    empId: 11, empName: 'Test barber', salaryCredits: 1200, targetCredits: 300,
    advanceDebits: 0, payoutDebits: 0, fundingCredits: 0,
  }] }),
}));
vi.mock('@/lib/reports/partnersEmployeeOverridesStore', () => ({
  loadPartnersEmployeeOverridesForBranch: async () => state.overrides,
  partnersOverridesRevision: () => 'fixture-revision',
}));
vi.mock('@/lib/reports/unifiedPartnerReportProofDraft', () => ({ getUnifiedPartnerProjectionProofDraft: async () => undefined }));
vi.mock('@/lib/services/partnerProductAllocationEvidence', () => ({ getPartnerProductAllocationEvidence: async () => undefined }));
vi.mock('@/lib/services/partnerEntitlementEvidenceService', () => ({ getPartnerEntitlementEvidence: async () => new Map() }));
vi.mock('@/lib/accounting/financialReportFlags', () => ({ isFinancialReportClassificationEnabled: () => false }));
vi.mock('@/lib/accounting/financialReportClassificationService', () => ({ maybeBuildClassificationPayload: vi.fn() }));
vi.mock('@/lib/branch/repository', () => ({ getBranchById: async () => state.branch }));
vi.mock('@/lib/branch/partnerShares', () => ({ getEffectiveBranchPartnerShares: async () => [], toPartnerPercentageList: () => [] }));
vi.mock('@/lib/services/storeIncomeService', () => ({ sumStoreOtherBusinessIncomeForMonth: async () => 0 }));
vi.mock('@/platform/masterData/tenantScope', () => ({ resolveLegacyBranchTenantId: async () => state.tenantId }));

describe('CUT Camp Caesar dynamic partner report policy', () => {
  beforeEach(() => {
    vi.stubEnv('CUT_CLUB_AUTH_TENANT_ID', cut);
    state.branch = { branchId: 3, branchCode: 'CAMP_CAESAR', branchName: 'Camp Caesar' };
    state.tenantId = cut;
    state.overrides = {};
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    [2026, 11, 3, 'CAMP_CAESAR', cut, 9000],
    [2026, 12, 3, 'CAMP_CAESAR', cut, 10000],
    [2027, 1, 3, 'CAMP_CAESAR', cut, 10000],
    [2026, 12, 1, 'GLEEM', cut, 9000],
    [2026, 12, 3, 'CAMP_CAESAR', other, 9000],
    [2026, 12, 3, 'OTHER', cut, 9000],
    [2026, 12, 4, 'CAMP_CAESAR', cut, 9000],
  ] as const)('matches both actual report and control sheet for %i-%i branch %i %s', async (year, month, branchId, branchCode, tenant, expected) => {
    state.branch = { branchId, branchCode, branchName: 'fixture' };
    state.tenantId = tenant;
    const report = await buildPartnersMonthlyReport(year, month, branchId);
    const control = await buildPartnersEmployeeControlSheet(year, month, branchId);
    expect(report.employeeSummary[0]).toMatchObject({ shopRevenue: expected, salaryAndTarget: 1500, advanceExcess: 0, hasSpecialAccounting: expected !== 10000 });
    expect(report.summary.totalRevenue).toBe(expected);
    expect(report.summary.operatingNet).toBe(expected - 1500);
    expect(control.employees[0].isBarber).toBe(true);
    expect(control.employees[0].live.shopRevenue).toBe(10000);
    expect(control.employees[0].override).toEqual(expected === 10000 ? null : { actualRevenue: { mode: 'subtract_pct', value: 10 } });
    const real = await buildPartnersMonthlyReport(year, month, branchId, { numbersMode: 'live' });
    expect(real.employeeSummary[0].shopRevenue).toBe(10000);
    expect(real.summary.totalRevenue).toBe(10000);
  });

  it.each(['', 'invalid'])('keeps legacy default without a valid canonical tenant configuration (%s)', async configured => {
    vi.stubEnv('CUT_CLUB_AUTH_TENANT_ID', configured);
    expect((await buildPartnersMonthlyReport(2026, 12, 3)).employeeSummary[0].shopRevenue).toBe(9000);
    expect((await buildPartnersEmployeeControlSheet(2026, 12, 3)).employees[0].override).toEqual({ actualRevenue: { mode: 'subtract_pct', value: 10 } });
  });

  it('preserves explicit revenue, salary and advance rules and leaves real-report numbers unchanged', async () => {
    const override = { actualRevenue: { mode: 'subtract_pct', value: 2 } as const, salaryAndTarget: { mode: 'static', value: 1300 } as const, advanceExcess: { mode: 'static', value: 0 } as const, note: 'explicit' };
    state.overrides = { '2026-12': { 11: override } };
    expect((await buildPartnersEmployeeControlSheet(2026, 12, 3)).employees[0].override).toEqual(override);
    expect((await buildPartnersMonthlyReport(2026, 12, 3)).employeeSummary[0]).toMatchObject({ shopRevenue: 9800, salaryAndTarget: 1300, advanceExcess: 0, hasSpecialAccounting: true });
    expect((await buildPartnersMonthlyReport(2026, 12, 3, { numbersMode: 'live' })).employeeSummary[0]).toMatchObject({ shopRevenue: 10000, salaryAndTarget: 1500, advanceExcess: 0, hasSpecialAccounting: false });
  });
});
