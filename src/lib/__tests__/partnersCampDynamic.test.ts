import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPartnersEmployeeControlSheet, buildPartnersMonthlyReport } from '@/lib/services/partnersReportService';
import type { PartnersOverridesMap } from '@/lib/reports/partnersEmployeeOverrides';

const cut = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const state = vi.hoisted(() => ({
  branch: { branchId: 3, branchCode: 'CAMP_CAESAR', branchName: 'Camp Caesar' },
  tenantId: '',
  overrides: {} as PartnersOverridesMap,
  employeeIds: [11],
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/services/employeeServicesReportService', () => ({
  getEmployeeActualInvoiceRevenueByEmployee: async () => state.employeeIds.map(employeeId => ({ employeeId, employeeName: 'Test barber ' + employeeId, actualInvoiceRevenue: 10000 })),
  getEmployeeJobById: async () => new Map(state.employeeIds.map(id => [id, 'barber'])),
  getEmployeeNamesById: async () => new Map(state.employeeIds.map(id => [id, 'Test barber ' + id])),
  getEmployeeServicesRevenue: async () => state.employeeIds.length * 10000,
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

describe('CUT exact pair dynamic partner report policy', () => {
  beforeEach(() => {
    vi.stubEnv('CUT_CLUB_AUTH_TENANT_ID', cut);
    state.branch = { branchId: 3, branchCode: 'CAMP_CAESAR', branchName: 'Camp Caesar' };
    state.tenantId = cut;
    state.overrides = {};
    state.employeeIds = [11];
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    [2025, 12, 3, 'CAMP_CAESAR', cut, 10000],
    ...Array.from({ length: 12 }, (_, i) => [2026, i + 1, 3, 'CAMP_CAESAR', cut, 10000] as const),
    ...Array.from({ length: 12 }, (_, i) => [2026, i + 1, 1, 'GLEEM', cut, 10000] as const),
    [2025, 12, 1, 'GLEEM', cut, 10000],
    [2025, 12, 3, 'CAMP_CAESAR', other, 9000],
    [2027, 12, 1, 'GLEEM', cut, 10000],
    [2027, 12, 3, 'CAMP_CAESAR', other, 9000],
    [2027, 1, 3, 'CAMP_CAESAR', cut, 10000],
    [2026, 12, 1, 'GLEEM', other, 9000],
    [2025, 12, 1, 'GLEEM', other, 9000],
    [2027, 12, 1, 'GLEEM', other, 9000],
    [2026, 12, 1, 'OTHER', cut, 9000],
    [2026, 12, 4, 'GLEEM', cut, 9000],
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

  it.each([[2025,12],[2026,6],[2026,12],[2027,1]])('preserves explicit rules and real report %i-%i', async (year, month) => {
    const override = { actualRevenue: { mode: 'subtract_pct', value: 2 } as const, salaryAndTarget: { mode: 'static', value: 1300 } as const, advanceExcess: { mode: 'static', value: 0 } as const, note: 'explicit' };
    state.overrides = { [`${year}-${String(month).padStart(2, '0')}`]: { 11: override } };
    expect((await buildPartnersEmployeeControlSheet(year, month, 3)).employees[0].override).toEqual(override);
    expect((await buildPartnersMonthlyReport(year, month, 3)).employeeSummary[0]).toMatchObject({ shopRevenue: 9800, salaryAndTarget: 1300, advanceExcess: 0, hasSpecialAccounting: true });
    expect((await buildPartnersMonthlyReport(year, month, 3, { numbersMode: 'live' })).employeeSummary[0]).toMatchObject({ shopRevenue: 10000, salaryAndTarget: 1500, advanceExcess: 0, hasSpecialAccounting: false });
  });
  it('inventories all stored Camp periods using aggregate counts only, separately from report rows', async () => {
    state.overrides = {
      '2025-03': { 11: { actualRevenue: 0, note: 'with numeric' }, 12: { note: 'private note' } },
      '2026-06': { 13: { paidSalaryOrAdvance: 0 }, 14: { advanceExcess: { mode: 'static', value: 0 } } },
      '2027-01': { 11: { note: 'future note' } },
    };
    const sheet = await buildPartnersEmployeeControlSheet(2026, 12, 3);
    expect(sheet.storedOverridePeriods).toEqual([
      { monthKey: '2025-03', numericOverrideCount: 1, noteOnlyCount: 1, storedTenPercentRevenueCount: 0 },
      { monthKey: '2026-06', numericOverrideCount: 2, noteOnlyCount: 0, storedTenPercentRevenueCount: 0 },
      { monthKey: '2027-01', numericOverrideCount: 0, noteOnlyCount: 1, storedTenPercentRevenueCount: 0 },
    ]);
    expect(JSON.stringify(sheet.storedOverridePeriods)).not.toContain('private note');
    expect(sheet.employees[0].override).toBeNull();
  });

  it.each([[2026,10],[2026,11]])('keeps only the two explicit Gleem adjustments and no automatic discount in %i-%i', async (year, month) => {
    state.branch = { branchId: 1, branchCode: 'GLEEM', branchName: 'Gleem' };
    state.employeeIds = [11, 12, 13];
    const first = { actualRevenue: { mode: 'subtract_pct', value: 2 } as const };
    const second = { actualRevenue: { mode: 'subtract_pct', value: 3 } as const };
    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    state.overrides = { [monthKey]: { 11: first, 12: second }, '2026-09': { 11: { actualRevenue: { mode: 'subtract_pct', value: 10 } }, 12: { note: 'private' } } };
    const report = await buildPartnersMonthlyReport(year, month, 1);
    const control = await buildPartnersEmployeeControlSheet(year, month, 1);
    expect(Object.fromEntries(report.employeeSummary.map(e => [e.employeeId, e.shopRevenue]))).toEqual({ 11: 9800, 12: 9700, 13: 10000 });
    expect(Object.fromEntries(control.employees.map(e => [e.employeeId, e.override]))).toEqual({ 11: first, 12: second, 13: null });
    expect(report.summary.totalRevenue).toBe(29500);
    expect(control.storedOverridePeriods).toEqual([
      { monthKey: '2026-09', numericOverrideCount: 1, noteOnlyCount: 1, storedTenPercentRevenueCount: 1 },
      { monthKey, numericOverrideCount: 2, noteOnlyCount: 0, storedTenPercentRevenueCount: 0 },
    ]);
    expect((await buildPartnersMonthlyReport(year, month, 1, { numbersMode: 'live' })).summary.totalRevenue).toBe(30000);
    expect((await buildPartnersMonthlyReport(2026, 9, 1)).employeeSummary.find(e => e.employeeId === 11)?.shopRevenue).toBe(9000);
  });

  it('does not inventory any other branch or unmatched tenant', async () => {
    state.overrides = { '2025-03': { 11: { actualRevenue: 1000 } } };
    state.branch = { branchId: 4, branchCode: 'OTHER', branchName: 'Other' };
    expect((await buildPartnersEmployeeControlSheet(2026, 12, 4)).storedOverridePeriods).toBeUndefined();
    state.branch = { branchId: 3, branchCode: 'CAMP_CAESAR', branchName: 'Camp Caesar' };
    state.tenantId = other;
    expect((await buildPartnersEmployeeControlSheet(2026, 12, 3)).storedOverridePeriods).toBeUndefined();
  });
});
