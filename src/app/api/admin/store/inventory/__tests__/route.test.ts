import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: vi.fn(), pool: vi.fn(), query: vi.fn(), input: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: mocks.access,
  isAuthResult: (v: { ok?: boolean }) => v?.ok === true,
}));
vi.mock('@/lib/db', () => ({
  getPool: mocks.pool, sql: { UniqueIdentifier: 'uuid', Int: 'int', NVarChar: (n: number) => n },
}));
import { GET } from '../route';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const request = (query: Record<string, string> = {}) => new NextRequest('http://localhost/api/admin/store/inventory?' + new URLSearchParams(query));
const rows = Array.from({ length: 51 }, (_, i) => ({
  InventoryID: i + 1, ClientID: 7, ClientName: 'Test customer', ClientPhone: '',
  ItemNameAr: 'Reward', ItemNameEn: null, VoucherCode: 'TEST', PurchasedAt: new Date('2026-11-01'),
  ExpiresAt: null, Status: 'ACTIVE', UsedAt: null, PurchasePriceCoins: 10, Notes: null,
}));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ ok: true, tenantId: A });
  const req = { input: mocks.input, query: mocks.query };
  mocks.input.mockReturnValue(req);
  mocks.pool.mockResolvedValue({ request: () => req });
  mocks.query.mockResolvedValue({ recordset: rows });
});
describe('admin reward inventory bounded read', () => {
  it('binds session tenant, literal search, status and paging with a single query', async () => {
    const res = await GET(request({ tenantId: B, search: "O'Neil%_", status: 'ACTIVE', page: '2' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.access).toHaveBeenCalledWith('/admin/cut-club');
    expect(mocks.input).toHaveBeenCalledWith('tenantId', 'uuid', A);
    expect(mocks.input).toHaveBeenCalledWith('searchLike', 202, "%O'Neil~%~_%");
    expect(mocks.input).toHaveBeenCalledWith('offset', 'int', 50);
    expect(mocks.input).toHaveBeenCalledWith('limit', 'int', 51);
    expect(mocks.input).toHaveBeenCalledWith('status', 30, 'ACTIVE');
    expect(mocks.query).toHaveBeenCalledTimes(1);
    const sqlText = mocks.query.mock.calls[0][0];
    expect(sqlText).toContain('c.TenantId = @tenantId');
    expect(sqlText).toContain('c.[Name] AS ClientName');
    expect(sqlText).toContain('c.Mobile AS ClientPhone');
    expect(sqlText).toContain('ORDER BY ci.PurchasedAt DESC, ci.InventoryID DESC');
    expect(sqlText).not.toContain("O'Neil");
    const data = await res.json();
    expect(data.items).toHaveLength(50);
    expect(data.pagination).toEqual({ page: 2, pageSize: 50, hasMore: true });
    expect(data.items[0]).toMatchObject({ inventoryId: 1, clientName: 'Test customer', priceCoins: 10 });
  });
  it('returns a verified empty page for another session tenant without accepting query tenant', async () => {
    mocks.access.mockResolvedValue({ ok: true, tenantId: B });
    mocks.query.mockResolvedValueOnce({ recordset: [] });
    const res = await GET(request({ tenantId: A }));
    expect(mocks.input).toHaveBeenCalledWith('tenantId', 'uuid', B);
    expect(await res.json()).toEqual({ ok: true, items: [], pagination: { page: 1, pageSize: 50, hasMore: false } });
  });
  it('rejects invalid filters before DB and denies unauthorized requests', async () => {
    const invalid: Record<string, string>[] = [{ page: '0' }, { page: '10001' }, { page: 'abc' }, { status: 'INVALID' }, { search: 'x'.repeat(101) }];
    for (const query of invalid) expect((await GET(request(query))).status).toBe(400);
    mocks.access.mockResolvedValue(NextResponse.json({ error: 'denied' }, { status: 403 }));
    expect((await GET(request())).status).toBe(403);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
});
