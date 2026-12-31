import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const mocks = vi.hoisted(() => ({
  save: vi.fn(), sheet: vi.fn(), session: vi.fn(), allowed: vi.fn(), branch: vi.fn(),
}));
vi.mock('@/lib/session', () => ({ getSession: mocks.session }));
vi.mock('@/lib/permissions-server', () => ({ canAccessPath: mocks.allowed }));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: mocks.branch,
  isActiveBranchContext: () => true,
}));
vi.mock('@/lib/db', () => ({ getPool: async () => ({ request: () => ({ query: async () => ({ recordset: [] }) }) }) }));
vi.mock('@/lib/services/partnersReportService', () => ({ buildPartnersEmployeeControlSheet: mocks.sheet }));
vi.mock('@/lib/reports/partnersEmployeeOverridesStore', () => ({
  savePartnersEmployeeOverridesForMonth: mocks.save,
  partnersOverridesRevision: () => 'next',
  PartnersOverridesConflictError: class extends Error {},
}));
import { GET, PUT } from '@/app/api/admin/reports/partners-overrides/route';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ UserID: 1, UserName: 'admin', UserLevel: 'admin' });
  mocks.allowed.mockResolvedValue(true);
  mocks.branch.mockResolvedValue({ branchId: 1, branchCode: 'GLEEM' });
  mocks.sheet.mockResolvedValue({
    branchId: 1, branchCode: 'GLEEM', branchName: 'Gleem', overridesRevision: 'next', employees: [
      { employeeId: 22, live: { salaryAndTarget: 6000, advanceExcess: 0, shopRevenue: null } },
    ],
  });
  mocks.save.mockResolvedValue({});
});
const request = (body: Record<string, unknown>) => new NextRequest('http://localhost/api/admin/reports/partners-overrides', {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    year: 2026, month: 11, branchId: 1, revision: 'old', ...body,
  }),
});
describe('manual financial override API', () => {
  it('persists fixed amounts equal to the current system values, including zero', async () => {
    const res = await PUT(request({ entries: [{ employeeId: 22, salaryAndTarget: { mode: 'static', value: 6000 }, advanceExcess: { mode: 'static', value: 0 } }] }));
    expect(res.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith('2026-11', {
      22: { salaryAndTarget: { mode: 'static', value: 6000 }, advanceExcess: { mode: 'static', value: 0 } },
    }, 1, 'GLEEM', 'old');
  });
  it('does not report success if the report reload no longer matches the committed revision', async () => {
    mocks.sheet.mockResolvedValueOnce({ overridesRevision: 'changed' });
    const res = await PUT(request({ entries: [{ employeeId: 22, salaryAndTarget: { mode: 'static', value: 6000 } }] }));
    expect(res.status).toBe(409);
  });
  it('rejects stale branch and invalid amounts without writing', async () => {
    expect((await PUT(request({ branchId: 2, entries: [] }))).status).toBe(409);
    expect((await PUT(request({ entries: [{ employeeId: 22, salaryAndTarget: { mode: 'static', value: 'invalid' } }] }))).status).toBe(400);
    expect((await PUT(request({ entries: [{ employeeId: 22, salaryAndTarget: { mode: 'static', value: null } }] }))).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe('read-only stored partner override inventory', () => {
  const requestGet = () => new NextRequest('http://localhost/api/admin/reports/partners-overrides?year=2026&month=12&branchId=1');
  const storedOverridePeriods = [{ monthKey: '2026-06', numericOverrideCount: 2, noteOnlyCount: 1, storedTenPercentRevenueCount: 0 }];
  const cutTenantId = '11111111-1111-4111-8111-111111111111';
  beforeEach(() => vi.stubEnv('CUT_CLUB_AUTH_TENANT_ID', cutTenantId));
  afterEach(() => vi.unstubAllEnvs());
  it('uses the signed branch rather than supplied branch ID, and never performs a save', async () => {
    mocks.branch.mockResolvedValue({ branchId: 3, branchCode: 'CAMP_CAESAR', tenantId: cutTenantId });
    mocks.sheet.mockResolvedValue({ branchId: 3, branchCode: 'CAMP_CAESAR', employees: [], overridesRevision: 'revision', storedOverridePeriods });
    const response = await GET(requestGet());
    expect(response.status).toBe(200);
    expect(mocks.sheet).toHaveBeenCalledWith(2026, 12, 3);
    expect((await response.json()).storedOverridePeriods).toEqual(storedOverridePeriods);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('returns the same aggregate inventory for an exact signed CUT Gleem branch', async () => {
    mocks.branch.mockResolvedValue({ branchId: 1, branchCode: 'GLEEM', tenantId: cutTenantId });
    mocks.sheet.mockResolvedValue({ branchId: 1, branchCode: 'GLEEM', employees: [], overridesRevision: 'revision', storedOverridePeriods });
    expect((await (await GET(requestGet())).json()).storedOverridePeriods).toEqual(storedOverridePeriods);
    expect(mocks.sheet).toHaveBeenCalledWith(2026, 12, 1);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('does not include inventory when service branch binding differs from the signed branch', async () => {
    mocks.sheet.mockResolvedValue({ branchId: 3, branchCode: 'CAMP_CAESAR', employees: [], overridesRevision: 'revision', storedOverridePeriods });
    const response = await GET(requestGet());
    expect((await response.json()).storedOverridePeriods).toBeUndefined();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('does not include inventory if the signed tenant binding differs despite matching branch', async () => {
    mocks.branch.mockResolvedValue({ branchId: 3, branchCode: 'CAMP_CAESAR', tenantId: '22222222-2222-4222-8222-222222222222' });
    mocks.sheet.mockResolvedValue({ branchId: 3, branchCode: 'CAMP_CAESAR', employees: [], overridesRevision: 'revision', storedOverridePeriods });
    expect((await (await GET(requestGet())).json()).storedOverridePeriods).toBeUndefined();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('does not read the sheet or inventory without a signed authorized session', async () => {
    mocks.session.mockResolvedValueOnce(null);
    expect((await GET(requestGet())).status).toBe(401);
    mocks.allowed.mockResolvedValueOnce(false);
    expect((await GET(requestGet())).status).toBe(403);
    expect(mocks.sheet).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
