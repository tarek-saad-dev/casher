import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const cx = vi.hoisted(() => ({ role: 'manager', canRead: true, calls: [] as Array<{ text: string; input: Record<string, unknown> }>,
  open: vi.fn(), methodExists: true, shiftExists: true }));
vi.mock('@/lib/api-auth', () => ({ requirePageAccess: async () => ({ ok: true, roles: [cx.role], isSuperAdmin: false }),
  isAuthResult: (auth: {ok?: boolean}) => Boolean(auth.ok) }));
vi.mock('@/lib/branch', () => ({ requireActiveBranchContext: async () => ({ branchId: 7, canViewReports: cx.canRead }),
  isActiveBranchContext: () => true }));
vi.mock('@/platform/masterData/tenantScope', () => ({ tenantIdForBranchContext: async () => 'signed-tenant' }));
vi.mock('@/lib/db', () => ({
  sql: { Int: 'INT', Date: 'DATE', UniqueIdentifier: 'UUID' },
  getPool: async () => {
    cx.open();
    return { request: () => {
      const input: Record<string, unknown> = {};
      const req = {
        input: (name: string, _type: unknown, value: unknown) => { input[name] = value; return req; },
        query: async (text: string) => {
          cx.calls.push({ text, input });
          if (text.includes('ID = @shiftMoveId AND BranchID')) return { recordset: cx.shiftExists ? [{ ID: 4 }] : [] };
          if (text.includes('PaymentID = @methodId AND TenantId')) return { recordset: cx.methodExists ? [{ PaymentID: 8 }] : [] };
          if (text.includes('AS hasLedger')) return { recordset: [{ hasLedger: 0, hasSettlement: 0 }] };
          return { recordset: [] };
        },
      }; return req;
    } };
  },
}));
beforeEach(() => { cx.role = 'manager'; cx.canRead = true; cx.methodExists = true; cx.shiftExists = true; cx.calls = []; cx.open.mockClear(); });
const request = (params: string) => new NextRequest('http://localhost/api/treasury/receipt-audit?' + params);
const valid = 'expectedBranchId=7&dateFrom=2026-12-01&dateTo=2026-12-21';

describe('retrospective receipt audit access and scopes', () => {
  it('denies cashier, missing branch grant, stale branch and overlong dates before SQL', async () => {
    cx.role = 'cashier'; expect((await GET(request(valid))).status).toBe(403);
    cx.role = 'manager'; cx.canRead = false; expect((await GET(request(valid))).status).toBe(403);
    cx.canRead = true; expect((await GET(request(valid.replace('BranchId=7','BranchId=8')))).status).toBe(409);
    expect((await GET(request(valid.replace('2026-12-21','2027-03-01')))).status).toBe(400);
    expect(cx.open).not.toHaveBeenCalled();
  });
  it('uses signed tenant/branch, exact business day and no hidden calendar filter', async () => {
    const response = await GET(request('expectedBranchId=7&branchId=99&newDay=2026-12-21&shiftMoveId=4&userId=3&paymentMethodKey=8'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(cx.calls[0].input).toEqual({ branchId: 7, shiftMoveId: 4 });
    expect(cx.calls[1].input).toEqual({ tenantId: 'signed-tenant', methodId: 8 });
    const { text, input } = cx.calls[3];
    expect(input).toEqual({ branchId: 7, tenantId: 'signed-tenant', newDay: '2026-12-21', shiftMoveId: 4, userId: 3, methodId: 8 });
    expect(text).toContain("cm.inOut = N'in'");
    expect(text).not.toContain('>= @dateFrom');
    const report = await response.json();
    expect(report).toMatchObject({ branchId: 7, rows: [], totalCents: 0, count: 0,
      scope: { shiftMoveId: 4, cashierFilterApplied: true, method: 8 } });
    expect(report.scope).not.toHaveProperty('userId');
  });
  it('does not disclose or process a shift not owned by the active branch', async () => {
    cx.shiftExists = false;
    const response = await GET(request(valid + '&shiftMoveId=965'));
    expect(response.status).toBe(400);
    expect(cx.calls).toHaveLength(1);
    expect(await response.json()).not.toHaveProperty('scope');
  });
  it('does not run an audit for a payment method outside the authorized tenant', async () => {
    cx.methodExists = false;
    expect((await GET(request(valid + '&paymentMethodKey=8'))).status).toBe(400);
    expect(cx.calls).toHaveLength(1);
  });
});

it('rejects malformed or duplicate trace IDs before opening SQL', async () => {
  expect((await GET(request(valid + '&traceIds=4,4'))).status).toBe(400);
  expect((await GET(request(valid + '&traceIds=1,2a'))).status).toBe(400);
  expect(cx.open).not.toHaveBeenCalled();
});
