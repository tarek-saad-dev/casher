import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  tenant: vi.fn(), access: vi.fn(), owner: vi.fn(), pool: vi.fn(), stats: vi.fn(),
  calls: [] as Array<{ text: string; params: Record<string, unknown> }>,
}));
vi.mock('@/lib/api-auth', () => ({
  requireTenantSession: mocks.tenant, requirePageAccess: mocks.access,
  isAuthResult: (auth: unknown) => Boolean((auth as { ok?: boolean })?.ok === true),
}));
vi.mock('@/platform/tenant/legacyBootstrapSeam', () => ({ resolveLegacyBootstrapTenantId: mocks.owner }));
vi.mock('@/lib/store/store.service', () => ({ getStoreStats: mocks.stats }));
vi.mock('@/lib/db', () => ({
  getPool: mocks.pool,
  sql: { UniqueIdentifier: 'uuid', Int: 'int', DateTime: 'datetime', NVarChar: (length: number) => length },
}));
import { GET as ledger } from '../ledger/route';
import { GET as stats } from '../stats/route';
import { GET as store } from '../../admin/store/stats/route';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const req = (path: string, query: Record<string, string> = {}) => new NextRequest('http://localhost/api/loyalty/' + path + '?' + new URLSearchParams(query));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls.length = 0;
  mocks.tenant.mockResolvedValue({ TenantId: A });
  mocks.access.mockResolvedValue({ ok: true, tenantId: A });
  mocks.owner.mockResolvedValue(A);
  mocks.stats.mockResolvedValue({ totalItems: 2 });
  mocks.pool.mockResolvedValue({
    request() {
      const params: Record<string, unknown> = {};
      const request = {
        input(name: string, _type: unknown, value: unknown) { params[name] = value; return request; },
        async query(text: string) {
          mocks.calls.push({ text, params: { ...params } });
          return { recordset: text.includes('COUNT(*) as total') && !text.includes('WITH LoyaltyStats') ? [{ total: 1 }] :
            text.includes('WITH LoyaltyStats') ? [{ totalLoyaltyClients: params.tenantId === A ? 1 : 2 }] :
            [{ LedgerID: params.tenantId === A ? 1 : 2, CreatedAt: '2026-12-01T10:00:00Z' }] };
        },
      };
      return request;
    },
  });
});
describe('legacy loyalty reporting read boundaries', () => {
  it('binds authenticated tenant on both count and row queries and does not interpolate search', async () => {
    const search = "O'Neil%_";
    const result = await ledger(req('ledger', { search, movementType: 'REDEEM', page: '2', limit: '5', tenantId: B }));
    expect(result.status).toBe(200);
    expect(mocks.calls).toHaveLength(2);
    for (const call of mocks.calls) {
      expect(call.text).toContain('c.TenantId = @tenantId');
      expect(call.text).toContain('LIKE @searchLike');
      expect(call.text).not.toContain(search);
      expect(call.params).toMatchObject({ tenantId: A, searchLike: "%O'Neil~%~_%", movementType: 'REDEEM' });
    }
    expect(mocks.calls[1].params).toMatchObject({ offset: 5, limit: 5 });
    expect(mocks.calls[1].text).toContain('OFFSET @offset ROWS');
    expect((await result.json()).ledger[0].LedgerID).toBe(1);
    mocks.tenant.mockResolvedValue({ TenantId: B });
    const next = await ledger(req('ledger', { tenantId: A }));
    expect((await next.json()).ledger[0].LedgerID).toBe(2);
    expect(mocks.calls.slice(2).every(call => call.params.tenantId === B)).toBe(true);
  });

  it('rejects malformed filters before acquiring a database connection', async () => {
    const invalid: Record<string, string>[] = [{ page: 'abc' }, { page: '99999999999' }, { limit: '0' }, { movementType: 'INVALID' }, { dateFrom: '2026-02-30' }, { dateFrom: '2026-12-03', dateTo: '2026-12-01' }];
    for (const query of invalid) {
      expect((await ledger(req('ledger', query))).status).toBe(400);
    }
    expect(mocks.pool).not.toHaveBeenCalled();
  });

  it('scopes all three statistics aggregates using the authenticated tenant', async () => {
    for (const tenant of [A, B]) {
      mocks.tenant.mockResolvedValue({ TenantId: tenant });
      const result = await stats(req('stats', { tenantId: tenant === A ? B : A }));
      expect(result.status).toBe(200);
      expect((await result.json()).totalLoyaltyClients).toBe(tenant === A ? 1 : 2);
      const call = mocks.calls.at(-1)!;
      expect(call.params.tenantId).toBe(tenant);
      expect(call.text.match(/c\.TenantId = @tenantId/g)).toHaveLength(3);
    }
  });

  it('returns authorization failures without querying data', async () => {
    mocks.tenant.mockResolvedValue(NextResponse.json({ error: 'denied' }, { status: 401 }));
    expect((await ledger(req('ledger'))).status).toBe(401);
    expect((await stats(req('stats'))).status).toBe(401);
    expect(mocks.pool).not.toHaveBeenCalled();
  });

  it('restricts legacy global store stats to the named owner after page authorization', async () => {
    mocks.access.mockResolvedValue({ ok: true, tenantId: B });
    expect((await store()).status).toBe(404);
    expect(mocks.stats).not.toHaveBeenCalled();
    mocks.access.mockResolvedValue({ ok: true, tenantId: A });
    expect((await store()).status).toBe(200);
    expect(mocks.stats).toHaveBeenCalledWith(A);
    mocks.stats.mockRejectedValueOnce(new Error('Store catalog ownership is not verified'));
    expect((await store()).status).toBe(500);
  });
});
