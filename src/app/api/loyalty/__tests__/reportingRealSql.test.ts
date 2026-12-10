import { NextRequest, NextResponse } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';

// Only the existing disposable CI SQL container. No shared staging or production credentials.
const enabled = process.env.CUT_CLUB_EPHEMERAL_SQL === '1' &&
  process.env.CUT_CLUB_EPHEMERAL_HOST === '127.0.0.1' && process.env.CI === 'true';
const auth = vi.hoisted(() => ({ tenant: vi.fn(), access: vi.fn(), owner: vi.fn() }));
let pool: mssql.ConnectionPool | null = null;
vi.mock('@/lib/api-auth', () => ({
  requireTenantSession: auth.tenant, requirePageAccess: auth.access,
  isAuthResult: (value: { ok?: boolean }) => value?.ok === true,
}));
vi.mock('@/platform/tenant/legacyBootstrapSeam', () => ({ resolveLegacyBootstrapTenantId: auth.owner }));
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: async () => {
    if (!pool) throw Error('DISPOSABLE_REPORTING_SQL_POOL_NOT_READY');
    return pool;
  },
}));
import { GET as ledger } from '../ledger/route';
import { GET as stats } from '../stats/route';
import { GET as store } from '../../admin/store/stats/route';

const A = '413d433e-f36b-1410-8820-009ec495c7e1';
const B = '513d433e-f36b-1410-8820-009ec495c7e2';
const req = (path: string, query: Record<string, string> = {}) =>
  new NextRequest('http://localhost/api/loyalty/' + path + '?' + new URLSearchParams(query));

describe.skipIf(!enabled)('CUT CLUB reporting: real disposable SQL isolation', () => {
  beforeAll(async () => {
    const password = process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
    if (!password || process.env.DB_SERVER || process.env.CLOUD_DB_SERVER) throw Error('UNSAFE_SQL_FIXTURE_ENV');
    pool = await new mssql.ConnectionPool({
      server: '127.0.0.1', port: 1433, database: 'last132_agent',
      user: 'drvo_agent', password, options: { encrypt: false, trustServerCertificate: true },
      connectionTimeout: 10000, requestTimeout: 15000,
      pool: { max: 2, min: 0, idleTimeoutMillis: 5000 },
    }).connect();
    const result = await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
    expect(result.recordset[0]).toMatchObject({ db: 'last132_agent', login: 'drvo_agent' });
  });
  afterAll(async () => { await pool?.close(); pool = null; });
  beforeEach(() => {
    auth.tenant.mockResolvedValue({ TenantId: A });
    auth.access.mockResolvedValue({ ok: true, tenantId: A });
    auth.owner.mockResolvedValue(A);
  });

  it('returns only matching customer/account ownership in count and paginated rows', async () => {
    const first = await ledger(req('ledger', { tenantId: B, limit: '1' }));
    expect(first.status).toBe(200);
    const data = await first.json();
    expect(data.pagination).toMatchObject({ totalCount: 2, totalPages: 2, page: 1 });
    expect(data.ledger).toHaveLength(1);
    const next = await ledger(req('ledger', { page: '2', limit: '1' }));
    expect(next.status).toBe(200);
    expect([data.ledger[0].LedgerID, (await next.json()).ledger[0].LedgerID].sort()).toEqual([51, 52]);
    auth.tenant.mockResolvedValue({ TenantId: B });
    const foreign = await ledger(req('ledger', { tenantId: A }));
    expect(foreign.status).toBe(200);
    const body = await foreign.json();
    expect(body.pagination.totalCount).toBe(1);
    expect(body.ledger.map((row: { LedgerID: number }) => row.LedgerID)).toEqual([53]);
  });

  it('executes real bound filters, treats wildcard characters literally and rejects malformed filters', async () => {
    const filtered = await ledger(req('ledger', { search: 'عميل تجريبي', movementType: 'EARN_SALE' }));
    expect(filtered.status).toBe(200);
    expect((await filtered.json()).ledger.map((row: { LedgerID: number }) => row.LedgerID)).toEqual([51]);
    const literal = await ledger(req('ledger', { search: "O'Neil%_" }));
    expect(literal.status).toBe(200);
    expect((await literal.json()).pagination.totalCount).toBe(0);
    expect((await ledger(req('ledger', { movementType: 'INVALID' }))).status).toBe(400);
  });

  it('aggregates two real tenants independently and excludes inconsistent ledger ownership', async () => {
    const result = await stats(req('stats', { tenantId: B }));
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ totalLoyaltyClients: 2, totalPointsBalance: 1035.75, goldCount: 2 });
    auth.tenant.mockResolvedValue({ TenantId: B });
    const foreign = await stats(req('stats', { tenantId: A }));
    expect(foreign.status).toBe(200);
    expect(await foreign.json()).toMatchObject({ totalLoyaltyClients: 1, totalPointsBalance: 9000, goldCount: 1 });
    // Derive today from SQL's clock so a run crossing midnight remains deterministic.
    const today = await pool!.request().query('SELECT COUNT(*) AS C FROM dbo.TblLoyaltyPointLedger WHERE LedgerID IN (51,52,53) AND CONVERT(date,CreatedAt)=CONVERT(date,GETDATE())');
    auth.tenant.mockResolvedValue({ TenantId: A });
    const check = await stats(req('stats'));
    if (today.recordset[0].C === 3) expect((await check.json()).todayEarnedPoints).toBe(27.25);
  });

  it('returns only owner inventory aggregates and refuses other tenants and unauthorized callers', async () => {
    const owner = await store();
    expect(owner.status).toBe(200);
    expect(await owner.json()).toMatchObject({ ok: true, stats: { totalItems: 1, totalCategories: 1, totalPurchases: 2, totalInventoryItems: 2 } });
    auth.access.mockResolvedValue({ ok: true, tenantId: B });
    expect((await store()).status).toBe(404);
    auth.access.mockResolvedValue(NextResponse.json({ error: 'denied' }, { status: 403 }));
    expect((await store()).status).toBe(403);
  });
});
