import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from './route';

const context = vi.hoisted(() => ({ roles: ['manager'], allowed: true, open: vi.fn(), query: vi.fn(),
  bindings: {} as Record<string, unknown> }));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: async () => ({ ok: true, isSuperAdmin: false, roles: context.roles }),
  isAuthResult: (a: { ok?: boolean }) => Boolean(a.ok),
}));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: async () => ({ branchId: 7, canViewReports: context.allowed }),
  isActiveBranchContext: () => true,
}));
vi.mock('@/platform/masterData/tenantScope', () => ({ tenantIdForBranchContext: async () => 'signed-tenant' }));
vi.mock('@/lib/db', () => ({
  sql: { Int: 'INT', Date: 'DATE', UniqueIdentifier: 'UUID' },
  getPool: async () => {
    context.open();
    const command = {
      input: (name: string, _type: unknown, value: unknown) => { context.bindings[name] = value; return command; },
      query: context.query,
    };
    return { request: () => command };
  },
}));
const request = (query: string) => new NextRequest('http://localhost/api/treasury/deduction-offset-review?' + query);
const valid = 'dateFrom=2026-12-01&dateTo=2026-12-21&expectedBranchId=7';
beforeEach(() => {
  context.roles = ['manager']; context.allowed = true; context.bindings = {};
  context.open.mockClear(); context.query.mockReset();
});
describe('deduction offset diagnostic surface', () => {
  it('blocks cashiers, missing branch permission, stale views and invalid dates before opening SQL', async () => {
    context.roles = ['cashier'];
    expect((await GET(request(valid))).status).toBe(403);
    context.roles = ['manager']; context.allowed = false;
    expect((await GET(request(valid))).status).toBe(403);
    context.allowed = true;
    expect((await GET(request(valid.replace('BranchId=7', 'BranchId=8')))).status).toBe(409);
    expect((await GET(request(valid.replace('12-21', '12-45')))).status).toBe(400);
    expect(context.open).not.toHaveBeenCalled();
  });
  it('queries the signed branch and exact receipt filters, returning aggregates only even if the result contains extra fields', async () => {
    context.query.mockResolvedValue({ recordset: [{
      reviewCount: 2, reviewAmount: 125, uniqueCandidateCount: 1, ambiguousCount: 0,
      withoutCandidateCount: 1, employeeName: 'do not return',
    }] });
    const response = await GET(request(valid + '&branchId=999&newDay=2026-12-20&shiftMoveId=9&userId=3'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(context.bindings).toMatchObject({
      branchId: 7, tenantId: 'signed-tenant', dateFrom: '2026-12-01', dateTo: '2026-12-21',
      shiftMoveId: 9, userId: 3, newDay: '2026-12-20',
    });
    expect(await response.json()).toEqual({
      branchId: 7, reviewCount: 2, reviewAmount: 125, uniqueCandidateCount: 1, ambiguousCount: 0, withoutCandidateCount: 1,
    });
  });
});
