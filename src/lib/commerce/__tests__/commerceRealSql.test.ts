/**
 * CUT STORE against a disposable SQL Server 2022 container on GitHub Actions only (never staging,
 * never production). Applies the real 061 migration file, then proves: catalog and availability,
 * one winner for the last unit, idempotent replay, holds, handover stock movement, cancel release,
 * return to quarantine, expiry and the booking check.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';

const pools = vi.hoisted(() => ({ pool: null as unknown }));
vi.mock('@/lib/db', async () => ({ sql: (await import('mssql')).default, getPool: async () => pools.pool }));

import { getStoreProduct, listStoreProducts } from '../catalog.service';
import { createOrder, expireStaleOrders, getOrderByToken, parseCreateOrderInput, transitionOrder } from '../order.service';
import { listOrders, parseListingInput, readCommerceAdmin, readOrderDetail, readStoreBranches, saveListing, setStockHold } from '../admin.service';
import { CommerceRuleError } from '../model';
import { applyCommerceOrderOnNewSale, assertCommerceInvoiceNotEdited, listPickupOrdersForPos, reopenCommerceOrderBeforeSaleDeletion } from '../posPickup.service';
import { applyInventoryMutation } from '@/lib/inventory/inventoryMutation.service';

const enabled = process.env.CI === 'true' && process.env.CUT_STORE_EPHEMERAL_SQL === '1' &&
  process.env.CUT_STORE_EPHEMERAL_HOST === '127.0.0.1' && !!process.env.CUT_STORE_EPHEMERAL_SA_PASSWORD &&
  !process.env.CLOUD_DB_SERVER && !process.env.DB_SERVER;

const DB = 'cut_store_disposable';
const T = '413d433e-f36b-1410-8820-009ec495c7e1';
const OTHER_T = '11111111-2222-4333-8444-555555555555';
const BRANCHES = [1, 3];
let pool: mssql.ConnectionPool;
let keySeq = 0;
const key = () => `test-key-${Date.now()}-${++keySeq}-abcdef`;

const cfg = (database: string) => ({
  server: '127.0.0.1', port: 1433, database, user: 'sa', password: process.env.CUT_STORE_EPHEMERAL_SA_PASSWORD!,
  options: { encrypt: false, trustServerCertificate: true }, pool: { max: 12, min: 0 }, requestTimeout: 30000,
});

const order = (over: Record<string, unknown>) => parseCreateOrderInput({
  idempotencyKey: key(), customerName: 'كريم', customerPhone: '01000000001', fulfillmentType: 'PICKUP_BRANCH',
  branchId: 1, paymentMethod: 'PAY_AT_BRANCH', lines: [{ variantId: 1, qty: 1 }], ...over,
});
const onHand = async (b: number, p: number) => Number((await pool.request().input('b', mssql.Int, b).input('p', mssql.Int, p)
  .query('SELECT QtyOnHand FROM dbo.TblBranchInventory WHERE BranchID=@b AND ProID=@p')).recordset[0]?.QtyOnHand ?? 0);
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof CommerceRuleError ? e.code : String(e); } };

describe.skipIf(!enabled)('CUT STORE in disposable SQL Server 2022', () => {
  beforeAll(async () => {
    const root = await new mssql.ConnectionPool(cfg('master')).connect();
    try {
      await root.request().query(`IF DB_ID(N'${DB}') IS NOT NULL THROW 51962,'CUT_STORE_EPHEMERAL_DB_COLLISION',1; CREATE DATABASE ${DB};`);
      // Production runs below compatibility level 130 (no STRING_SPLIT); test at that level.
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
        QtyOnHand DECIMAL(10,2) NOT NULL DEFAULT 0, ReorderLevel DECIMAL(10,2) NULL, LastMovementAt DATETIME2(0) NULL,
        CreatedAt DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME(), UpdatedAt DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME(), RowVer ROWVERSION,
        CONSTRAINT UQ_BI UNIQUE(BranchID, ProID));
      CREATE TABLE dbo.TblInventoryMovement(MovementID BIGINT IDENTITY PRIMARY KEY, BranchID INT NOT NULL, ProID INT NOT NULL,
        QuantityDelta DECIMAL(10,2) NOT NULL, QuantityBefore DECIMAL(10,2) NOT NULL, QuantityAfter DECIMAL(10,2) NOT NULL,
        MovementType NVARCHAR(40) NOT NULL, ReferenceType NVARCHAR(40) NOT NULL, ReferenceID NVARCHAR(64) NOT NULL, ReferenceLineID NVARCHAR(64) NULL,
        BusinessDayID INT NULL, ShiftMoveID INT NULL, UserID INT NULL, Reason NVARCHAR(400) NULL, IdempotencyKey NVARCHAR(120) NOT NULL UNIQUE,
        ReversalOfMovementID BIGINT NULL, CreatedAt DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME());
      CREATE TABLE dbo.TblClient(ClientID INT PRIMARY KEY, Mobile NVARCHAR(32) NULL, TenantId UNIQUEIDENTIFIER NULL);
      CREATE TABLE dbo.Location(LocationID INT IDENTITY PRIMARY KEY, LegacyBranchId INT NOT NULL, TenantId UNIQUEIDENTIFIER NOT NULL, Status NVARCHAR(20) NOT NULL);
      CREATE TABLE dbo.Bookings(BookingID INT PRIMARY KEY, BookingCode NVARCHAR(20) NULL, ClientID INT NULL, BranchID INT NOT NULL, BookingDate DATE NOT NULL, Status NVARCHAR(30) NOT NULL);
    `);
    const sqlFile = readFileSync(path.join(process.cwd(), 'db/drvo-migrations/061-cut-store-commerce/schema.sql'), 'utf8');
    for (const batch of sqlFile.split(/^\s*GO\s*$/m).map((s) => s.trim()).filter(Boolean)) await pool.request().batch(batch);
    // Re-runnable: applying twice changes nothing.
    for (const batch of sqlFile.split(/^\s*GO\s*$/m).map((s) => s.trim()).filter(Boolean)) await pool.request().batch(batch);
    await pool.request().input('t', mssql.UniqueIdentifier, T).input('o', mssql.UniqueIdentifier, OTHER_T).query(`
      INSERT dbo.TblBranch VALUES (1, N'جليم'), (3, N'كامب شيزار');
      INSERT dbo.TblCat VALUES (11, N'منتجات', N'pro', @t), (20, N'خدمات', N'serv', @t);
      INSERT dbo.TblPro(ProID,CatID,ProType,ProName,ProNameAr,PPrice,SPrice1,isDeleted,TenantId) VALUES
        (100,11,N'pro',N'Clay',N'كلاي',80,200,0,@t),(101,11,N'pro',N'Clay big',N'كلاي كبير',120,300,0,@t),
        (102,11,N'pro',N'Oil',N'زيت دقن',100,250,0,@t),(103,11,N'pro',N'Off',N'موقوف',10,20,1,@t),
        (200,20,N'serv',N'Fade',N'فيد',0,180,0,@t),(300,11,N'pro',N'Other',N'تاني',1,10,0,@o);
      INSERT dbo.TblBranchInventory(BranchID,ProID,QtyOnHand) VALUES (1,100,1),(3,100,3),(1,101,5),(1,102,4),(3,102,-2);
      INSERT dbo.TblClient(ClientID, Mobile) VALUES (501, N'01000000001'), (502, N'01000000002');
      INSERT dbo.Location(LegacyBranchId,TenantId,Status) VALUES (1,@t,N'active'),(3,@t,N'active');
      INSERT dbo.Bookings VALUES (9001, N'BK-AAAA3', 501, 1, DATEADD(DAY, 2, CAST(GETDATE() AS date)), N'confirmed'),
        (9002, N'BK-AAAA4', 502, 1, DATEADD(DAY, 2, CAST(GETDATE() AS date)), N'confirmed'),
        (9003, N'BK-AAAA5', 501, 1, DATEADD(DAY, -2, CAST(GETDATE() AS date)), N'confirmed'),
        (9004, N'BK-AAAA6', 501, 1, DATEADD(DAY, 2, CAST(GETDATE() AS date)), N'cancelled');
    `);
    await saveListing(T, 7, null, parseListingInput({ slug: 'matte-clay', titleAr: 'ماط كلاي', categoryKey: 'styling', holdLevel: 4, shineLevel: 1,
      status: 'PUBLISHED', variants: [{ proId: 100, sizeLabelAr: '100 مل', sizeMl: 100, isDefault: true }, { proId: 101, sizeLabelAr: '150 مل', sizeMl: 150 }],
      media: [{ url: 'https://res.cloudinary.com/x/clay.jpg', altAr: 'كلاي' }] }));
    await saveListing(T, 7, null, parseListingInput({ slug: 'beard-oil', titleAr: 'زيت الدقن', categoryKey: 'beard', status: 'PUBLISHED',
      variants: [{ proId: 102 }] }));
    await saveListing(T, 7, null, parseListingInput({ slug: 'draft-thing', titleAr: 'مسودة', status: 'DRAFT', variants: [{ proId: 103 }] }));
  }, 120_000);

  afterAll(async () => { await pool?.close(); });

  it('refuses services, other tenants, a product listed twice and a duplicate slug', async () => {
    expect(await code(saveListing(T, 7, null, parseListingInput({ slug: 'fade', titleAr: 'فيد', variants: [{ proId: 200 }] })))).toBe('NOT_RETAIL_PRODUCT');
    expect(await code(saveListing(T, 7, null, parseListingInput({ slug: 'other', titleAr: 'تاني', variants: [{ proId: 300 }] })))).toBe('NOT_RETAIL_PRODUCT');
    expect(await code(saveListing(T, 7, null, parseListingInput({ slug: 'clay-again', titleAr: 'كلاي', variants: [{ proId: 100 }] })))).toBe('ALREADY_LISTED');
    expect(await code(saveListing(T, 7, null, parseListingInput({ slug: 'matte-clay', titleAr: 'كلاي', variants: [{ proId: 9999 }] })))).toBe('NOT_RETAIL_PRODUCT');
    expect(await code(saveListing(T, 7, null, parseListingInput({ slug: 'off', titleAr: 'موقوف', status: 'PUBLISHED', variants: [{ proId: 103 }] })))).toBe('ALREADY_LISTED');
  });

  it('lists only published products with cashier prices and per-branch stock; negative shelf counts as zero', async () => {
    const list = await listStoreProducts(T, BRANCHES);
    expect(list.map((p) => p.slug)).toEqual(['matte-clay', 'beard-oil']);
    const clay = list[0];
    expect(clay.variants[0]).toMatchObject({ proId: 100, price: 200, isDefault: true, pricePer100Ml: 200, availableByBranch: { '1': 1, '3': 3 } });
    expect(clay.fromPrice).toBe(200);
    expect(clay.imageUrl).toBe('https://res.cloudinary.com/x/clay.jpg');
    expect(list[1].variants[0].availableByBranch).toEqual({ '1': 4, '3': 0 });
    expect(await listStoreProducts(OTHER_T, BRANCHES)).toEqual([]);
    expect((await getStoreProduct(T, 'matte-clay', BRANCHES))?.media).toHaveLength(1);
    expect(await getStoreProduct(T, 'draft-thing', BRANCHES)).toBeNull();
  });

  it('gives the last unit at Gleem to exactly one of two simultaneous checkouts', async () => {
    const results = await Promise.allSettled([createOrder(T, BRANCHES, order({})), createOrder(T, BRANCHES, order({ customerPhone: '01000000002' }))]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0].reason as CommerceRuleError).code).toBe('OUT_OF_STOCK');
    const p = await getStoreProduct(T, 'matte-clay', BRANCHES);
    expect(p!.variants.find((v) => v.proId === 100)!.availableByBranch['1']).toBe(0);
    expect(await onHand(1, 100)).toBe(1); // nothing leaves the shelf until handover
  });

  it('answers the same order for the same key, and counts the line total in the database', async () => {
    const input = order({ branchId: 3, lines: [{ variantId: 1, qty: 2 }] });
    const a = await createOrder(T, BRANCHES, input);
    const b = await createOrder(T, BRANCHES, input);
    expect(b.replay).toBe(true);
    expect(b.orderNumber).toBe(a.orderNumber);
    expect(a.grandTotal).toBe(400);
    expect(a.orderNumber).toMatch(/^CS\d{2}-\d{5}$/);
    const view = await getOrderByToken(T, a.token);
    expect(view).toMatchObject({ status: 'PLACED', grandTotal: 400, lines: [{ qty: 2, unitPrice: 200, lineTotal: 400 }] });
    expect(JSON.stringify(view)).not.toContain('01000000001');
    expect(await getOrderByToken(OTHER_T, a.token)).toBeNull();
  });

  it('keeps testers and salon-use units off sale', async () => {
    await setStockHold({ tenantId: T, branchId: 1, proId: 101, bucket: 'TESTER', qty: 1, userId: 7, allowedBranchIds: BRANCHES });
    await setStockHold({ tenantId: T, branchId: 1, proId: 101, bucket: 'INTERNAL_USE', qty: 3, userId: 7, allowedBranchIds: BRANCHES });
    const p = await getStoreProduct(T, 'matte-clay', BRANCHES);
    expect(p!.variants.find((v) => v.proId === 101)!.availableByBranch['1']).toBe(1);
    expect(await code(createOrder(T, BRANCHES, order({ lines: [{ variantId: 2, qty: 2 }] })))).toBe('OUT_OF_STOCK');
    expect(await code(setStockHold({ tenantId: OTHER_T, branchId: 1, proId: 101, bucket: 'TESTER', qty: 1, userId: 7, allowedBranchIds: BRANCHES }))).toBe('PRODUCT_NOT_FOUND');
  });

  it('takes stock off the shelf once at pickup, and a return goes back under inspection', async () => {
    const o = await createOrder(T, BRANCHES, order({ lines: [{ variantId: 3, qty: 2 }] }));
    // A pay-at-branch pickup closes only through a POS invoice (see the POS test); this one is paid elsewhere.
    await pool.request().input('id', mssql.Int, o.orderId).query(`UPDATE dbo.TblCommerceOrder SET PaymentMethod=N'CASH_ON_DELIVERY' WHERE CommerceOrderID=@id`);
    for (const to of ['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'PICKED_UP'] as const)
      await transitionOrder({ tenantId: T, orderId: o.orderId, to, actor: 'STAFF', userId: 7, note: null });
    expect(await onHand(1, 102)).toBe(2);
    const mv = await pool.request().query(`SELECT MovementType, QuantityDelta, ReferenceType FROM dbo.TblInventoryMovement WHERE ProID=102 ORDER BY MovementID`);
    expect(mv.recordset).toEqual([{ MovementType: 'ONLINE_SALE', QuantityDelta: -2, ReferenceType: 'COMMERCE_ORDER' }]);
    expect(await code(transitionOrder({ tenantId: T, orderId: o.orderId, to: 'PICKED_UP', actor: 'STAFF', userId: 7, note: null }))).toBe('TRANSITION_NOT_ALLOWED');
    await transitionOrder({ tenantId: T, orderId: o.orderId, to: 'RETURNED', actor: 'STAFF', userId: 7, note: 'wrong item' });
    expect(await onHand(1, 102)).toBe(4);
    const p = await getStoreProduct(T, 'beard-oil', BRANCHES);
    expect(p!.variants[0].availableByBranch['1']).toBe(2); // 4 on hand, 2 in quarantine
  });

  it('releases stock when the customer cancels before confirmation, not after', async () => {
    const o = await createOrder(T, BRANCHES, order({ branchId: 3, lines: [{ variantId: 1, qty: 1 }] }));
    await transitionOrder({ tenantId: T, orderId: o.orderId, to: 'CANCELLED', actor: 'CUSTOMER', userId: null, note: null });
    const after = await getStoreProduct(T, 'matte-clay', BRANCHES);
    expect(after!.variants.find((v) => v.proId === 100)!.availableByBranch['3']).toBe(1); // 3 minus the 2 still held by the replay test
    const c = await createOrder(T, BRANCHES, order({ branchId: 3, lines: [{ variantId: 1, qty: 1 }] }));
    await transitionOrder({ tenantId: T, orderId: c.orderId, to: 'CONFIRMED', actor: 'STAFF', userId: 7, note: null });
    expect(await code(transitionOrder({ tenantId: T, orderId: c.orderId, to: 'CANCELLED', actor: 'CUSTOMER', userId: null, note: null }))).toBe('TRANSITION_NOT_ALLOWED');
  });

  it('expires an unconfirmed hold and puts the stock back', async () => {
    const o = await createOrder(T, BRANCHES, order({ lines: [{ variantId: 3, qty: 1 }] }));
    await pool.request().input('id', mssql.Int, o.orderId).query(`
      UPDATE dbo.TblCommerceOrder SET ReservedUntil=DATEADD(MINUTE,-1,SYSUTCDATETIME()) WHERE CommerceOrderID=@id;
      UPDATE dbo.TblCommerceReservation SET ExpiresAt=DATEADD(MINUTE,-1,SYSUTCDATETIME()) WHERE CommerceOrderID=@id;`);
    expect(await expireStaleOrders(T)).toBeGreaterThanOrEqual(1);
    const r = await pool.request().input('id', mssql.Int, o.orderId).query(`
      SELECT o.Status, r.Status AS R FROM dbo.TblCommerceOrder o JOIN dbo.TblCommerceReservation r ON r.CommerceOrderID=o.CommerceOrderID WHERE o.CommerceOrderID=@id`);
    expect(r.recordset[0]).toEqual({ Status: 'CANCELLED', R: 'EXPIRED' });
  });

  it('pickup with a booking only for an upcoming live booking of the same phone at that branch', async () => {
    const withBooking = (n: number, phone = '01000000001') =>
      code(createOrder(T, BRANCHES, order({ fulfillmentType: 'PICKUP_WITH_BOOKING', bookingCode: `bk-aaaa${n - 8998}`, customerPhone: phone, lines: [{ variantId: 3, qty: 1 }] })));
    expect(await withBooking(9002)).toBe('BOOKING_NOT_USABLE');
    expect(await withBooking(9003)).toBe('BOOKING_NOT_USABLE');
    expect(await withBooking(9004)).toBe('BOOKING_NOT_USABLE');
    expect(await withBooking(9001)).toBe('OK');
    const linked = await pool.request().query(`SELECT TOP 1 BookingID FROM dbo.TblCommerceOrder WHERE FulfillmentType=N'PICKUP_WITH_BOOKING' ORDER BY CommerceOrderID DESC`);
    expect(linked.recordset[0].BookingID).toBe(9001);
    expect(() => order({ fulfillmentType: 'PICKUP_WITH_BOOKING', bookingCode: '9001', lines: [{ variantId: 3, qty: 1 }] })).toThrow(CommerceRuleError);
  });

  it('gives staff the branch names, retail stock, and an order with its lines, booking and history', async () => {
    expect(await readStoreBranches(T, BRANCHES)).toEqual([{ id: 1, name: 'جليم' }, { id: 3, name: 'كامب شيزار' }]);
    expect(await readStoreBranches(OTHER_T, BRANCHES)).toEqual([]);
    const view = await readCommerceAdmin(T, BRANCHES);
    expect(view.retailProducts.map((p) => p.proId)).not.toContain(200);
    expect(view.retailProducts.map((p) => p.proId)).not.toContain(300);
    const o = await createOrder(T, BRANCHES, order({ fulfillmentType: 'PICKUP_WITH_BOOKING', bookingCode: 'BK-AAAA3', lines: [{ variantId: 3, qty: 1 }] }));
    await transitionOrder({ tenantId: T, orderId: o.orderId, to: 'CONFIRMED', actor: 'STAFF', userId: 7, note: 'اتصلنا بيه' });
    const d = await readOrderDetail(T, o.orderId);
    expect(d!.order.BookingCode).toBe('BK-AAAA3');
    expect(d!.lines.map((l) => [l.NameAr, l.Qty, l.StockState])).toEqual([[expect.any(String), 1, 'ACTIVE']]);
    expect(d!.events.map((e) => e.ToStatus)).toEqual(['PLACED', 'CONFIRMED']);
    expect(await readOrderDetail(OTHER_T, o.orderId)).toBeNull();
    expect((await listOrders(T, 'CONFIRMED')).some((r) => r.CommerceOrderID === o.orderId)).toBe(true);
  });

  it('closes a pay-at-branch pickup with a POS invoice once, and reopens it when that invoice is deleted', async () => {
    await pool.request().query(`UPDATE dbo.TblBranchInventory SET QtyOnHand=QtyOnHand+5 WHERE BranchID=1 AND ProID=101`);
    const o = await createOrder(T, BRANCHES, order({ customerPhone: '01000000077', lines: [{ variantId: 2, qty: 2 }] }));
    for (const to of ['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP'] as const)
      await transitionOrder({ tenantId: T, orderId: o.orderId, to, actor: 'STAFF', userId: 7, note: null });
    expect(await code(transitionOrder({ tenantId: T, orderId: o.orderId, to: 'PICKED_UP', actor: 'STAFF', userId: 7, note: null }))).toBe('PICKUP_NEEDS_INVOICE');
    const waiting = await listPickupOrdersForPos(T, 1, '0077');
    expect(waiting.map((w) => w.orderId)).toEqual([o.orderId]);
    expect(waiting[0].lines).toEqual([expect.objectContaining({ proId: 101, qty: 2, unitPrice: 300 })]);
    expect(await listPickupOrdersForPos(T, 3, '0077')).toEqual([]);
    expect(await listPickupOrdersForPos(OTHER_T, 1, null)).toEqual([]);
    const before = await onHand(1, 101);
    const sale = async (invId: number, branchId: number, qty: number) => {
      const tx = new mssql.Transaction(pool);
      await tx.begin();
      try {
        await applyInventoryMutation(tx as never, { branchId, proId: 101, quantityDelta: -qty, movementType: 'SALE', referenceType: 'SALE_INVOICE',
          referenceId: `مبيعات:${invId}`, referenceLineId: '0:101', userId: 7, reason: 'POS sale', idempotencyKey: `SALE:test:${invId}:${Date.now()}`, allowNegativeOverride: true });
        await applyCommerceOrderOnNewSale(tx as never, { tenantId: T, branchId, invId, invType: 'مبيعات', userId: 7, orderId: o.orderId, items: [{ proId: 101, qty }] });
        await tx.commit();
        return 'OK';
      } catch (e) { await tx.rollback(); return e instanceof CommerceRuleError ? e.code : String(e); }
    };
    expect(await sale(70001, 3, 2)).toBe('ORDER_OTHER_BRANCH');
    expect(await sale(70001, 1, 1)).toBe('ORDER_LINES_MISSING');
    expect(await onHand(1, 101)).toBe(before); // both rolled back with the sale
    expect(await sale(70002, 1, 2)).toBe('OK');
    expect(await onHand(1, 101)).toBe(before - 2); // once, by the POS sale
    const closed = await readOrderDetail(T, o.orderId);
    expect([closed!.order.Status, closed!.order.PaymentStatus, closed!.order.SaleInvID]).toEqual(['PICKED_UP', 'PAID', 70002]);
    expect(closed!.lines.map((l) => l.StockState)).toEqual(['CONSUMED']);
    const online = await pool.request().input('id', mssql.Int, o.orderId).query(`SELECT COUNT(*) AS N FROM dbo.TblCommerceReservation WHERE CommerceOrderID=@id AND MovementID IS NOT NULL`);
    expect(online.recordset[0].N).toBe(0);
    expect(await sale(70003, 1, 2)).toBe('ORDER_ALREADY_INVOICED');
    expect(await code(transitionOrder({ tenantId: T, orderId: o.orderId, to: 'RETURNED', actor: 'STAFF', userId: 7, note: null }))).toBe('ORDER_CLOSED_BY_INVOICE');
    const edit = new mssql.Transaction(pool);
    await edit.begin();
    expect(await code(assertCommerceInvoiceNotEdited(edit as never, T, 70002))).toBe('ORDER_INVOICE_LOCKED');
    await assertCommerceInvoiceNotEdited(edit as never, OTHER_T, 70002);
    await edit.rollback();
    const del = new mssql.Transaction(pool);
    await del.begin();
    await reopenCommerceOrderBeforeSaleDeletion(del as never, T, 70002);
    await del.commit();
    const reopened = await readOrderDetail(T, o.orderId);
    expect([reopened!.order.Status, reopened!.order.PaymentStatus, reopened!.order.SaleInvID]).toEqual(['READY_FOR_PICKUP', 'UNPAID', null]);
    expect(reopened!.lines.map((l) => l.StockState)).toEqual(['ACTIVE']);
    expect((await listPickupOrdersForPos(T, 1, o.orderNumber)).map((w) => w.orderId)).toEqual([o.orderId]);
  });

  it('keeps delivery closed and card payment out until they are chosen', async () => {
    expect(await code(createOrder(T, BRANCHES, order({ fulfillmentType: 'DELIVERY', branchId: null, paymentMethod: 'CASH_ON_DELIVERY',
      address: { city: 'الإسكندرية', line: 'شارع 1' } })))).toBe('DELIVERY_UNAVAILABLE');
    expect(() => order({ paymentMethod: 'CARD' })).toThrow(CommerceRuleError);
  });
});
