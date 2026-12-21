import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';

// Opt-in shared staging schema smoke. No fixtures, mutations, customer rows or PII logs.
// The real two-tenant behavioral proof is performed in the disposable SQL suite.
const enabled = process.env.CUT_CLUB_STAGING_READ_ONLY === '1' &&
  process.env.CUT_CLUB_STAGING_HOST === '127.0.0.1' &&
  process.env.CUT_CLUB_STAGING_PORT === '14330' &&
  process.env.CUT_CLUB_STAGING_DATABASE === 'last132_agent' &&
  process.env.CUT_CLUB_STAGING_USER === 'drvo_agent' && process.env.CI === 'true';
const auth = vi.hoisted(() => ({ tenant: vi.fn(), access: vi.fn(), owner: vi.fn() }));
let pool: mssql.ConnectionPool | null = null;
let absentTenant: string;
let owner: string;
vi.mock('@/lib/api-auth', () => ({
  requireTenantSession: auth.tenant, requirePageAccess: auth.access,
  isAuthResult: (value: { ok?: boolean }) => value?.ok === true,
}));
vi.mock('@/platform/tenant/legacyBootstrapSeam', () => ({ resolveLegacyBootstrapTenantId: auth.owner }));
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: async () => {
    if (!pool) throw Error('STAGING_REPORTING_SQL_POOL_NOT_READY');
    return pool;
  },
}));
import { GET as ledger } from '../ledger/route';
import { GET as stats } from '../stats/route';
import { GET as store } from '../../admin/store/stats/route';

const req = (path: string, query: Record<string, string> = {}) =>
  new NextRequest('http://localhost/api/loyalty/' + path + '?' + new URLSearchParams(query));

describe.skipIf(!enabled)('CUT CLUB shared staging reporting schema (read only)', () => {
  beforeAll(async () => {
    const password = process.env.CUT_CLUB_STAGING_PASSWORD;
    if (!password || process.env.DB_SERVER || process.env.CLOUD_DB_SERVER) throw Error('UNSAFE_STAGING_REPORTING_ENV');
    pool = await new mssql.ConnectionPool({
      server: '127.0.0.1', port: 14330, database: 'last132_agent',
      user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true },
      connectionTimeout: 10000, requestTimeout: 15000,
      pool: { max: 2, min: 0, idleTimeoutMillis: 5000 },
    }).connect();
    const identity = await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
    if (identity.recordset[0]?.db !== 'last132_agent' || identity.recordset[0]?.login !== 'drvo_agent') {
      throw Error('STAGING_REPORTING_IDENTITY_MISMATCH');
    }
    absentTenant = randomUUID();
    const missing = await pool.request().input('tenant', mssql.UniqueIdentifier, absentTenant).query(`
      SELECT CASE WHEN EXISTS (SELECT 1 FROM dbo.Tenant WHERE TenantId = @tenant)
        OR EXISTS (SELECT 1 FROM dbo.TblClient WHERE TenantId = @tenant)
        THEN 1 ELSE 0 END AS found
    `);
    if (missing.recordset[0]?.found !== 0) throw Error('STAGING_REPORTING_PROBE_SCOPE_NOT_EMPTY');
    const bootstrap = await pool.request().query(`
      SELECT TenantId FROM dbo.Tenant WHERE Code = N'CASHER_BOOT' AND Status = N'active'
    `);
    if (bootstrap.recordset.length !== 1 || !bootstrap.recordset[0]?.TenantId) throw Error('STAGING_BOOTSTRAP_OWNER_NOT_VERIFIED');
    owner = String(bootstrap.recordset[0].TenantId);
    auth.owner.mockResolvedValue(owner);
  });
  afterAll(async () => { await pool?.close(); pool = null; });

  it('executes ledger count and paged projection against actual schema with no customer rows', async () => {
    auth.tenant.mockResolvedValue({ TenantId: absentTenant });
    const result = await ledger(req('ledger', { tenantId: owner, search: 'schema-probe', movementType: 'EARN_SALE',
      dateFrom: '2026-01-01', dateTo: '2026-12-31', page: '1', limit: '1' }));
    expect(result.status).toBe(200);
    const body = await result.json();
    // Never log response contents if the scope is unexpectedly not empty.
    expect(Array.isArray(body.ledger) && body.ledger.length === 0).toBe(true);
    expect(body.pagination?.totalCount === 0).toBe(true);
  });

  it('executes all loyalty aggregate projections on the actual schema with zero tenant rows', async () => {
    auth.tenant.mockResolvedValue({ TenantId: absentTenant });
    const result = await stats(req('stats', { tenantId: owner }));
    expect(result.status).toBe(200);
    const body = await result.json();
    const fields = ['totalLoyaltyClients', 'totalPointsBalance', 'totalLifetimeEarned', 'totalLifetimeAdjusted',
      'totalVisits', 'totalSpend', 'bronzeCount', 'silverCount', 'goldCount', 'vipCount',
      'todayEarnedPoints', 'todayManualAdjustments', 'todayReversedPoints'];
    expect(fields.every(key => body[key] === 0)).toBe(true);
  });

  it('checks store aggregate compatibility for the bootstrap owner without displaying counts', async () => {
    auth.access.mockResolvedValue({ ok: true, tenantId: absentTenant });
    expect((await store()).status).toBe(404);
    auth.access.mockResolvedValue({ ok: true, tenantId: owner });
    const result = await store();
    // A non-global catalog intentionally blocks this report; do not mark its readiness green.
    if (result.status !== 200) throw Error('STAGING_STORE_REPORT_UNAVAILABLE_REVIEW_CATALOG_OWNERSHIP_OR_SCHEMA');
    const data = await result.json();
    const fields = ['totalItems', 'activeItems', 'inactiveItems', 'featuredItems', 'outOfStockItems',
      'totalCategories', 'activeCategories', 'totalPurchases', 'totalInventoryItems'];
    expect(data.ok === true && fields.every(key => Number.isInteger(data.stats?.[key]) && data.stats[key] >= 0)).toBe(true);
    auth.access.mockResolvedValue(NextResponse.json({ error: 'denied' }, { status: 403 }));
    expect((await store()).status).toBe(403);
  });
});
