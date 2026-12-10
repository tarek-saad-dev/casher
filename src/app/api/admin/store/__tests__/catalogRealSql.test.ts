import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';

const enabled = process.env.CUT_CLUB_EPHEMERAL_SQL === '1' &&
  process.env.CUT_CLUB_EPHEMERAL_HOST === '127.0.0.1' && process.env.CI === 'true';
const auth = vi.hoisted(() => ({ access: vi.fn(), owner: vi.fn() }));
let pool: mssql.ConnectionPool | null = null;
let owner: string;
let foreign: string;
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: auth.access,
  isAuthResult: (value: { ok?: boolean }) => value?.ok === true,
}));
vi.mock('@/platform/tenant/legacyBootstrapSeam', () => ({
  resolveLegacyBootstrapTenantId: auth.owner,
}));
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: async () => {
    if (!pool) throw Error('DISPOSABLE_CATALOG_POOL_NOT_READY');
    return pool;
  },
}));

import * as items from '../items/route';
import * as item from '../items/[id]/route';
import * as categories from '../categories/route';
import * as category from '../categories/[id]/route';
import { GET as storeStats } from '../stats/route';

const req = (method = 'GET', body?: object) => new NextRequest('http://localhost/api/admin/store/items', {
  method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
});
const id = (value: number) => ({ params: Promise.resolve({ id: String(value) }) });
const newItem = { categoryId: 1, code: 'NEW', nameAr: 'تجريبي', nameEn: 'New', itemType: 'CUSTOM', priceCoins: 10 };
const newCategory = { code: 'NEW-CAT', nameAr: 'تجريبي', nameEn: 'New category' };

describe.skipIf(!enabled)('CUT CLUB catalog ownership on disposable SQL (no shared staging or production)', () => {
  beforeAll(async () => {
    const password = process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
    if (!password || process.env.DB_SERVER || process.env.CLOUD_DB_SERVER ||
        process.env.CUT_CLUB_STAGING_PASSWORD) throw Error('UNSAFE_CATALOG_TEST_ENV');
    pool = await new mssql.ConnectionPool({
      server: '127.0.0.1', port: 1433, database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true },
      connectionTimeout: 10000, requestTimeout: 15000, pool: { max: 2, min: 0, idleTimeoutMillis: 5000 },
    }).connect();
    const identity = await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
    if (identity.recordset[0]?.db !== 'last132_agent' || identity.recordset[0]?.login !== 'drvo_agent') {
      throw Error('CATALOG_DISPOSABLE_IDENTITY_MISMATCH');
    }
    const tenants = await pool.request().query(
      "SELECT TenantId, Code FROM dbo.Tenant WHERE Status=N'active' AND Code IN (N'CUT_SALON_TEST',N'FOREIGN_TEST')"
    );
    owner = String(tenants.recordset.find(x => x.Code === 'CUT_SALON_TEST')?.TenantId ?? '');
    foreign = String(tenants.recordset.find(x => x.Code === 'FOREIGN_TEST')?.TenantId ?? '');
    if (!owner || !foreign || owner === foreign) throw Error('CATALOG_FIXTURE_TENANTS_MISSING');
    auth.owner.mockResolvedValue(owner);
  });
  afterAll(async () => { await pool?.close(); pool = null; });

  it('denies all foreign-tenant reads and writes, preserving every synthetic row', async () => {
    auth.access.mockResolvedValue({ ok: true, tenantId: foreign });
    const snapshot = async () => (await pool!.request().query(
      'SELECT ItemID,NameEn,IsActive,CategoryID,SalonID FROM dbo.TblLoyaltyStoreItem ORDER BY ItemID; SELECT CategoryID,NameEn,IsActive,SalonID FROM dbo.TblLoyaltyStoreCategory ORDER BY CategoryID;'
    )).recordsets;
    const before = await snapshot();
    for (const call of [
      () => items.GET(req()), () => items.POST(req('POST', newItem)),
      () => item.GET(req(), id(15)), () => item.PATCH(req('PATCH', { nameEn: 'Denied' }), id(15)),
      () => item.DELETE(req('DELETE'), id(15)), () => categories.GET(),
      () => categories.POST(req('POST', newCategory)),
      () => category.PATCH(req('PATCH', { nameEn: 'Denied' }), id(1)),
      () => category.DELETE(req('DELETE'), id(1)),
    ]) expect((await call()).status).toBe(404);
    expect(await snapshot()).toEqual(before);
  });

  it('owner lists only supported global rows and cannot edit scoped or linked records', async () => {
    auth.access.mockResolvedValue({ ok: true, tenantId: owner });
    const result = await items.GET(req());
    expect(result.status).toBe(200);
    expect((await result.json()).items.map((x: {itemId: number}) => x.itemId)).toEqual([15]);
    const cats = await categories.GET();
    expect(cats.status).toBe(200);
    expect((await cats.json()).categories.map((x: {categoryId: number}) => x.categoryId)).toEqual([1,3]);
    for (const n of [16,17,18]) {
      expect((await item.GET(req(), id(n))).status).toBe(404);
      expect((await item.PATCH(req('PATCH', { nameEn: 'Denied' }), id(n))).status).toBe(404);
      expect((await item.DELETE(req('DELETE'), id(n))).status).toBe(404);
    }
    for (const n of [2,3]) {
      expect((await category.PATCH(req('PATCH', { nameEn: 'Denied' }), id(n))).status).toBe(404);
      expect((await category.DELETE(req('DELETE'), id(n))).status).toBe(404);
    }
    const protectedRows = await pool!.request().query(
      'SELECT ItemID,NameEn,IsActive FROM dbo.TblLoyaltyStoreItem WHERE ItemID IN (16,17,18) ORDER BY ItemID'
    );
    expect(protectedRows.recordset.map(x => x.NameEn)).toEqual(['Scoped','Mixed','Linked']);
    expect(protectedRows.recordset.every(x => x.IsActive)).toBe(true);
  });

  it('fails closed for aggregate stats after scoped fixture rows are present', async () => {
    auth.access.mockResolvedValue({ ok: true, tenantId: owner });
    const response = await storeStats();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ok:false,error:'Failed to load stats'});
  });

  it('rejects cross-scope category and invalid tier without writing', async () => {
    auth.access.mockResolvedValue({ ok: true, tenantId: owner });
    const total = async () => (await pool!.request().query('SELECT COUNT(*) AS n FROM dbo.TblLoyaltyStoreItem')).recordset[0].n;
    const before = await total();
    expect((await items.POST(req('POST', {...newItem, categoryId: 2}))).status).not.toBe(200);
    expect((await items.POST(req('POST', {...newItem, minTierCode: 'MISSING'}))).status).not.toBe(200);
    expect((await item.PATCH(req('PATCH', {categoryId: 2, nameEn:'Denied'}), id(15))).status).toBe(404);
    expect((await item.PATCH(req('PATCH', {minTierCode: 'MISSING', nameEn:'Denied'}), id(15))).status).toBe(404);
    expect((await item.PATCH(req('PATCH', {serviceId: 123}), id(15))).status).toBe(400);
    expect(await total()).toBe(before);
    const actual = await item.GET(req(), id(15));
    expect((await actual.json()).item).toMatchObject({categoryId:1,nameEn:'Global',minTierCode:'GOLD',serviceId:null});
  });

  it('owner can create, read, update and deactivate supported global records', async () => {
    auth.access.mockResolvedValue({ ok: true, tenantId: owner });
    const createdCategory = await categories.POST(req('POST', newCategory));
    expect(createdCategory.status).toBe(200);
    const cid = (await createdCategory.json()).category.categoryId;
    const created = await items.POST(req('POST', {...newItem, categoryId:cid, minTierCode:'GOLD'}));
    expect(created.status).toBe(200);
    const iid = (await created.json()).item.itemId;
    expect((await item.GET(req(), id(iid))).status).toBe(200);
    expect((await item.PATCH(req('PATCH', {nameEn:'Updated'}), id(iid))).status).toBe(200);
    expect((await category.PATCH(req('PATCH', {nameEn:'Updated category'}), id(cid))).status).toBe(200);
    expect((await item.DELETE(req('DELETE'), id(iid))).status).toBe(200);
    expect((await category.DELETE(req('DELETE'), id(cid))).status).toBe(200);
    const result = await pool!.request().input('item',mssql.Int,iid).input('cat',mssql.Int,cid).query(
      'SELECT i.SalonID AS ItemSalon,c.SalonID AS CategorySalon,i.IsActive AS ItemActive,c.IsActive AS CategoryActive,i.NameEn AS ItemName,c.NameEn AS CategoryName FROM dbo.TblLoyaltyStoreItem i JOIN dbo.TblLoyaltyStoreCategory c ON c.CategoryID=i.CategoryID WHERE i.ItemID=@item AND c.CategoryID=@cat'
    );
    expect(result.recordset[0]).toMatchObject({ItemSalon:null,CategorySalon:null,ItemActive:false,CategoryActive:false,ItemName:'Updated',CategoryName:'Updated category'});
  });
});
