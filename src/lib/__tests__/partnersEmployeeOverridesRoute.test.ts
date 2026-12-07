import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const mocks = vi.hoisted(() => ({ save: vi.fn(), sheet: vi.fn() }));
vi.mock('@/lib/session', () => ({ getSession: async () => ({ UserID: 1, UserName: 'admin', UserLevel: 'admin' }) }));
vi.mock('@/lib/permissions-server', () => ({ canAccessPath: async () => true }));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: async () => ({ branchId: 1, branchCode: 'GLEEM' }),
  isActiveBranchContext: () => true,
}));
vi.mock('@/lib/db', () => ({ getPool: vi.fn() }));
vi.mock('@/lib/services/partnersReportService', () => ({ buildPartnersEmployeeControlSheet: mocks.sheet }));
vi.mock('@/lib/reports/partnersEmployeeOverridesStore', () => ({
  savePartnersEmployeeOverridesForMonth: mocks.save,
  partnersOverridesRevision: () => 'next',
  PartnersOverridesConflictError: class extends Error {},
}));
import { PUT } from '@/app/api/admin/reports/partners-overrides/route';

beforeEach(() => {
  vi.clearAllMocks();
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
    }, 1, 'GLEEM', 'old', 1);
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
