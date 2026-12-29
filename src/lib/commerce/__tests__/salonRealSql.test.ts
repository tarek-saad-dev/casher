/**
 * CUT STORE salon link against a disposable SQL Server 2022 container on GitHub Actions only (never
 * staging, never production), at production's compatibility level (110). Applies the real 061 and 065
 * migration files, then proves: products used on a visit and the tip are saved per invoice of this
 * branch only, replace on save and never move stock; the member sees the last visit with buyable
 * products; barber picks; one open try request per product and the POS marks it tried once.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';

const pools = vi.hoisted(() => ({ pool: null as unknown, session: null as unknown }));
vi.mock('@/lib/db', async () => ({ sql: (await import('mssql')).default, getPool: async () => pools.pool }));
vi.mock('@/lib/cut-club/memberOtp', () => ({ getCutClubSession: async (t: unknown) => (t === 'good-token' ? pools.session : null) }));

import { listPublicBarberPicks, listTrialsForClient, loadMemberLastVisit, markTrialTried, readBarberPicksAdmin, requestTrial, saveBarberPicks, saveVisitProducts } from '../salon.service';
import { parseListingInput, saveListing } from '../admin.service';
import { CommerceRuleError } from '../model';
import { clientsForPhones } from '../posPickup.service';
import { parseReportDays, storeReport } from '../report.service';

const enabled = process.env.CI === 'true' && process.env.CUT_STORE_EPHEMERAL_SQL === '1' &&
  process.env.CUT_STORE_EPHEMERAL_HOST === '127.0.0.1' && !!process.env.CUT_STORE_EPHEMERAL_SA_PASSWORD &&
  !process.env.CLOUD_DB_SERVER && !process.env.DB_SERVER;

const DB = 'cut_store_salon_disposable';
const T = '413d433e-f36b-1410-8820-009ec495c7e1';
const OTHER_T = '11111111-2222-4333-8444-555555555555';
let pool: mssql.ConnectionPool;
const cfg = (database: string) => ({
  server: '127.0.0.1', port: 1433, database, user: 'sa', password: process.env.CUT_STORE_EPHEMERAL_SA_PASSWORD!,
  options: { encrypt: false, trustServerCertificate: true }, pool: { max: 8, min: 0 }, requestTimeout: 30000,
});
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof CommerceRuleError ? e.code : String(e); } };
const runFile = async (rel: string) => {
  const sqlFile = readFileSync(path.join(process.cwd(), rel), 'utf8');
  for (const batch of sqlFile.split(/^\s*GO\s*$/m).map((s) => s.trim()).filter(Boolean)) await pool.request().batch(batch);
};

describe.skipIf(!enabled)('CUT STORE salon link in disposable SQL Server 2022', () => {
  beforeAll(async () => {
    vi.stubEnv('CUT_STORE_BRANCH_IDS', '1,3');
    const root = await new mssql.ConnectionPool(cfg('master')).connect();
    try {
      await root.request().query(`IF DB_ID(N'${DB}') IS NOT NULL THROW 51963,'CUT_STORE_EPHEMERAL_DB_COLLISION',1; CREATE DATABASE ${DB};`);
      await root.request().query(`ALTER DATABASE ${DB} SET COMPATIBILITY_LEVEL = 110;`);
    } finally { await root.close(); }
    pool = await new mssql.ConnectionPool(cfg(DB)).connect();
    pools.pool = pool;
    await pool.request().batch(`
      CREATE TABLE dbo.TblBranch(BranchID INT PRIMARY KEY, BranchName NVARCHAR(100) NULL);
      CREATE TABLE dbo.TblCat(CatID INT PRIMARY KEY, CatName NVARCHAR(100) NULL, CatType NVARCHAR(20) NULL, TenantId UNIQUEIDENTIFIER NULL);
      CREATE TABLE dbo.TblPro(ProID INT PRIMARY KEY, CatID INT NULL, ProType NVARCHAR(20) NULL, ProName NVARCHAR(200) NULL, ProNameAr NVARCHAR(200) NULL,
        PPrice DECIMAL(10,2) NULL, SPrice1 DECIMAL(10,2) NULL, ImageUrl NVARCHAR(1000) NULL, Brand NVARCHAR(100) NULL, isDeleted BIT NULL, TenantId UNIQUEIDENTIFIER NOT NULL);
      CREATE TABLE dbo.TblBranchInventory(BranchInventoryID INT IDENTITY PRIMARY KEY, BranchID INT NOT NULL, ProID INT NOT NULL,
        QtyOnHand DECIMAL(10,2) NOT NULL DEFAULT 0, CONSTRAINT UQ_BI UNIQUE(BranchID, ProID));
      CREATE TABLE dbo.TblClient(ClientID INT PRIMARY KEY, Mobile NVARCHAR(32) NULL, TenantId UNIQUEIDENTIFIER NOT NULL);
      CREATE TABLE dbo.TblEmp(EmpID INT PRIMARY KEY, EmpName NVARCHAR(100) NULL, Job NVARCHAR(50) NULL, isActive BIT NULL, TenantId UNIQUEIDENTIFIER NOT NULL);
      CREATE TABLE dbo.Location(LocationID INT IDENTITY PRIMARY KEY, LegacyBranchId INT NOT NULL, TenantId UNIQUEIDENTIFIER NOT NULL, Status NVARCHAR(20) NOT NULL);
      CREATE TABLE dbo.TblinvServHead(invID INT NOT NULL, invType NVARCHAR(20) NOT NULL, invDate DATE NOT NULL, ClientID INT NULL, BranchID INT NULL, PRIMARY KEY(invID, invType));
      CREATE TABLE dbo.TblinvServDetail(LineID INT IDENTITY PRIMARY KEY, invID INT NOT NULL, invType NVARCHAR(20) NOT NULL, ProID INT NULL, EmpID INT NULL, ProType NVARCHAR(20) NULL);
    `);
    await runFile('db/drvo-migrations/061-cut-store-commerce/schema.sql');
    await runFile('db/drvo-migrations/065-cut-store-salon-link/schema.sql');
    await runFile('db/drvo-migrations/065-cut-store-salon-link/schema.sql'); // re-runnable
    await pool.request().input('t', mssql.UniqueIdentifier, T).input('o', mssql.UniqueIdentifier, OTHER_T).query(`
      INSERT dbo.TblBranch VALUES (1, N'جليم'), (3, N'كامب شيزار');
      INSERT dbo.Location(LegacyBranchId,TenantId,Status) VALUES (1,@t,N'active'),(3,@t,N'active');
      INSERT dbo.TblCat VALUES (10, N'منتجات', N'pro', @t), (20, N'خدمات', N'serv', @t);
      INSERT dbo.TblPro(ProID,CatID,ProType,ProName,SPrice1,TenantId) VALUES
        (101,10,N'pro',N'كلاي مطفي',300,@t),(102,10,N'pro',N'زيت دقن',250,@t),(103,10,N'pro',N'سبراي ملح',200,@t),
        (900,20,N'serv',N'قص شعر',200,@t),(901,20,N'serv',N'دقن',100,@t),(950,10,N'pro',N'منتج تينانت تاني',99,@o);
      INSERT dbo.TblBranchInventory(BranchID,ProID,QtyOnHand) VALUES (1,101,5),(1,102,0),(3,102,2),(1,103,4);
      INSERT dbo.TblClient VALUES (7, N'01000000007', @t), (8, N'01000000008', @t);
      INSERT dbo.TblEmp VALUES (31, N'أحمد', N'حلاق', 1, @t), (32, N'[TEST] barber', N'حلاق', 1, @t), (33, N'محمود', N'حلاق', 0, @t);
      INSERT dbo.TblinvServHead VALUES (5001, N'مبيعات', CAST(GETDATE() AS date), 7, 1), (5002, N'مبيعات', CAST(GETDATE() AS date), 8, 3);
      INSERT dbo.TblinvServDetail(invID,invType,ProID,EmpID,ProType) VALUES (5001,N'مبيعات',900,31,N'serv'),(5001,N'مبيعات',901,31,N'serv'),(5002,N'مبيعات',900,31,N'serv');
    `);
    const listing = (slug: string, proId: number, status: 'PUBLISHED' | 'DRAFT') => parseListingInput({
      slug, titleAr: slug, categoryKey: 'styling', status, variants: [{ proId, isDefault: true }], media: [] });
    await saveListing(T, 1, null, listing('matte-clay', 101, 'PUBLISHED'));
    await saveListing(T, 1, null, listing('beard-oil', 102, 'PUBLISHED'));
    await saveListing(T, 1, null, listing('salt-spray', 103, 'DRAFT'));
    pools.session = { linkStatus: 'ACTIVE', legacyClientId: 7, tenantId: T, accountId: 'a' };
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    const root = await new mssql.ConnectionPool(cfg('master')).connect();
    try { await root.request().query(`ALTER DATABASE ${DB} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${DB};`); } finally { await root.close(); }
  });

  it('saves the products used and the tip for an invoice of this branch only, replaces on save, never moves stock', async () => {
    expect(await code(saveVisitProducts({ tenantId: T, userId: 1, branchId: 3, invId: 5001, proIds: [101], tipAr: null }))).toBe('INVOICE_NOT_FOUND');
    expect(await code(saveVisitProducts({ tenantId: T, userId: 1, branchId: 1, invId: 5001, proIds: [900], tipAr: null }))).toBe('NOT_RETAIL_PRODUCT');
    expect(await code(saveVisitProducts({ tenantId: T, userId: 1, branchId: 1, invId: 5001, proIds: [950], tipAr: null }))).toBe('NOT_RETAIL_PRODUCT');
    const before = (await pool.request().query('SELECT SUM(QtyOnHand) AS Q FROM dbo.TblBranchInventory')).recordset[0].Q;
    expect(await saveVisitProducts({ tenantId: T, userId: 1, branchId: 1, invId: 5001, proIds: [103, 101], tipAr: 'كمية صغيرة على شعر ناشف' })).toEqual({ saved: 2, tip: true });
    expect(await saveVisitProducts({ tenantId: T, userId: 1, branchId: 1, invId: 5001, proIds: [101, 102, 103], tipAr: 'كمية صغيرة على شعر ناشف' })).toEqual({ saved: 3, tip: true });
    const rows = (await pool.request().query('SELECT ProID, EmpID, ClientID FROM dbo.TblCommerceVisitProduct WHERE SaleInvID=5001 ORDER BY SortOrder')).recordset;
    expect(rows).toEqual([{ ProID: 101, EmpID: 31, ClientID: 7 }, { ProID: 102, EmpID: 31, ClientID: 7 }, { ProID: 103, EmpID: 31, ClientID: 7 }]);
    expect((await pool.request().query('SELECT SUM(QtyOnHand) AS Q FROM dbo.TblBranchInventory')).recordset[0].Q).toBe(before);
  });

  it('the member sees the last visit with buyable store products, the rest by name, and the tip', async () => {
    expect(await loadMemberLastVisit('bad-token')).toBe('SESSION_REQUIRED');
    const v = await loadMemberLastVisit('good-token');
    if (!v || v === 'SESSION_REQUIRED') throw new Error('no visit');
    expect(v.invId).toBe(5001);
    expect(v.branchName).toBe('جليم');
    expect(v.barberName).toBe('أحمد');
    expect(v.services).toEqual(['قص شعر', 'دقن']);
    expect(v.products.map((p) => p.slug)).toEqual(['matte-clay', 'beard-oil']);
    expect(v.products.find((p) => p.slug === 'beard-oil')?.inStock).toBe(true);
    expect(v.usedNotInStore).toEqual(['سبراي ملح']);
    expect(v.tipAr).toBe('كمية صغيرة على شعر ناشف');
    pools.session = { linkStatus: 'ACTIVE', legacyClientId: 8, tenantId: T, accountId: 'b' };
    const other = await loadMemberLastVisit('good-token');
    if (!other || other === 'SESSION_REQUIRED') throw new Error('no visit');
    expect(other.products).toEqual([]);
    expect(other.tipAr).toBeNull();
    pools.session = { linkStatus: 'ACTIVE', legacyClientId: 7, tenantId: T, accountId: 'a' };
  });

  it('barber picks: active barbers only, published pages only on the store', async () => {
    const admin = await readBarberPicksAdmin(T);
    expect(admin.barbers.map((b) => b.empId)).toEqual([31]);
    const [clay, , spray] = (await pool.request().query('SELECT CommerceProductID AS Id FROM dbo.TblCommerceProduct ORDER BY CommerceProductID')).recordset.map((r: { Id: number }) => r.Id);
    expect(await code(saveBarberPicks({ tenantId: T, userId: 1, empId: 33, picks: [] }))).toBe('BARBER_NOT_FOUND');
    expect(await saveBarberPicks({ tenantId: T, userId: 1, empId: 31, picks: [{ productId: spray, noteAr: null }, { productId: clay, noteAr: 'لشعر قصير' }] })).toEqual({ saved: 2 });
    const pub = await listPublicBarberPicks(T, [1, 3]);
    expect(pub).toHaveLength(1);
    expect(pub[0].name).toBe('أحمد');
    expect(pub[0].picks.map((p) => [p.product.slug, p.noteAr])).toEqual([['matte-clay', 'لشعر قصير']]);
    expect(await listPublicBarberPicks(OTHER_T, [1, 3])).toEqual([]);
  });

  it('one open try request per product; the POS marks it tried once', async () => {
    expect(await requestTrial('bad-token', 'matte-clay')).toBe('SESSION_REQUIRED');
    expect(await code(requestTrial('good-token', 'salt-spray'))).toBe('PRODUCT_NOT_FOUND');
    const a = await requestTrial('good-token', 'matte-clay');
    const b = await requestTrial('good-token', 'matte-clay');
    if (a === 'SESSION_REQUIRED' || b === 'SESSION_REQUIRED') throw new Error('session');
    expect(a.created).toBe(true);
    expect(b).toEqual({ trialId: a.trialId, created: false });
    const list = await listTrialsForClient(T, 7);
    expect(list.map((x) => x.trialId)).toEqual([a.trialId]);
    const v = await loadMemberLastVisit('good-token');
    if (!v || v === 'SESSION_REQUIRED') throw new Error('no visit');
    expect(v.trials.map((x) => x.product.slug)).toEqual(['matte-clay']);
    expect(await code(markTrialTried({ tenantId: T, userId: 1, branchId: 1, trialId: a.trialId, clientId: 8 }))).toBe('TRIAL_NOT_OPEN');
    expect(await markTrialTried({ tenantId: T, userId: 1, branchId: 1, trialId: a.trialId, clientId: 7 })).toEqual({ ok: true });
    expect(await code(markTrialTried({ tenantId: T, userId: 1, branchId: 1, trialId: a.trialId, clientId: 7 }))).toBe('TRIAL_NOT_OPEN');
    expect(await listTrialsForClient(T, 7)).toEqual([]);
    const again = await requestTrial('good-token', 'matte-clay');
    if (again === 'SESSION_REQUIRED') throw new Error('session');
    expect(again.created).toBe(true);
  });
  it('a store order finds its customer by phone only when one profile has it', async () => {
    await pool.request().input('t', mssql.UniqueIdentifier, T).input('o', mssql.UniqueIdentifier, OTHER_T)
      .query(`INSERT dbo.TblClient VALUES (9, N'+201000000009', @t), (10, N'01000000010', @t), (11, N'201000000010', @t), (12, N'01000000012', @o)`);
    const m = await clientsForPhones(pool, T, ['01000000007', '+20 100 000 0009', '01000000010', '01000000012', 'not a phone']);
    expect([...m.entries()].sort()).toEqual([['01000000007', 7], ['01000000009', 9]]);
  });
  it('the report counts products used on a visit and tried products the customer bought later', async () => {
    await pool.request().query(`INSERT dbo.TblinvServHead VALUES (5003, N'مبيعات', CAST(GETDATE() AS date), 7, 3);
      INSERT dbo.TblinvServDetail(invID,invType,ProID,EmpID,ProType) VALUES (5003,N'مبيعات',101,NULL,N'pro');`);
    expect(parseReportDays('7')).toBe(7);
    expect(parseReportDays('365')).toBe(30);
    const r = await storeReport(T, 30);
    expect(r.orders).toEqual({ total: 0, done: 0, open: 0, lost: 0, revenue: 0, withCustomer: 0 });
    expect(r.salon).toEqual({ visits: 1, visitProducts: 3, boughtAfterVisit: 1, trialsRequested: 2, trialsTried: 1, boughtAfterTry: 1 });
    expect((await storeReport(OTHER_T, 30)).salon).toEqual({ visits: 0, visitProducts: 0, boughtAfterVisit: 0, trialsRequested: 0, trialsTried: 0, boughtAfterTry: 0 });
  });
});
