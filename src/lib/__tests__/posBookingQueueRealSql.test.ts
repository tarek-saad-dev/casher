/**
 * POS bookings queue against a disposable SQL Server 2022 container on GitHub
 * Actions only (never staging, never production). Creates its own database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';

const pools = vi.hoisted(() => ({ pool: null as unknown }));
vi.mock('@/lib/db', async () => ({ sql: (await import('mssql')).default, getPool: async () => pools.pool }));

import { listBookingQueueForBranch, ensureCashierHandoffForBooking, readQueueClientExtras } from '@/lib/booking/posBookingQueue';
import { claimHandoffForPos, markHandoffCharged, upsertEmployeeHandoff } from '@/lib/booking/cashierHandoff';
import { cairoWallClockMinutes } from '@/lib/booking/posBookingQueueShared';

const enabled = process.env.CI === 'true' && process.env.POS_QUEUE_EPHEMERAL_SQL === '1' &&
  process.env.POS_QUEUE_EPHEMERAL_HOST === '127.0.0.1' && !!process.env.POS_QUEUE_EPHEMERAL_SA_PASSWORD &&
  !process.env.CLOUD_DB_SERVER && !process.env.DB_SERVER;

const DB = 'pos_booking_queue_disposable';
const T = '413d433e-f36b-1410-8820-009ec495c7e1';
const OTHER_T = '11111111-2222-4333-8444-555555555555';
const BRANCH = 1;
let pool: mssql.ConnectionPool;

const cfg = (database: string) => ({
  server: '127.0.0.1', port: 1433, database, user: 'sa', password: process.env.POS_QUEUE_EPHEMERAL_SA_PASSWORD!,
  options: { encrypt: false, trustServerCertificate: true }, pool: { max: 12, min: 0 }, requestTimeout: 30000,
});

/** Salon wall clock date + HH:MM, `offset` minutes from now. */
function at(offset: number): { date: string; time: string } {
  const iso = new Date((cairoWallClockMinutes() + offset) * 60_000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

let nextBooking = 100;
async function booking(opts: {
  offset: number; client?: number | null; emp?: number | null; status?: string; branch?: number;
  converted?: number | null; notes?: string | null; services?: Array<{ pro: number; emp?: number | null; qty?: number; price?: number }>;
}): Promise<number> {
  const id = ++nextBooking;
  const { date, time } = at(opts.offset);
  await pool.request()
    .input('id', mssql.Int, id).input('c', mssql.Int, opts.client === undefined ? 501 : opts.client)
    .input('e', mssql.Int, opts.emp === undefined ? 11 : opts.emp).input('d', mssql.Date, date)
    .input('t', mssql.VarChar(8), time + ':00').input('s', mssql.NVarChar(30), opts.status ?? 'confirmed')
    .input('b', mssql.Int, opts.branch ?? BRANCH).input('conv', mssql.Int, opts.converted ?? null)
    .input('n', mssql.NVarChar(500), opts.notes ?? null)
    .query(`SET IDENTITY_INSERT dbo.Bookings ON;
      INSERT dbo.Bookings(BookingID,ClientID,AssignedEmpID,BookingDate,StartTime,Status,BranchID,ConvertedInvID,Notes)
      VALUES(@id,@c,@e,@d,CAST(@t AS TIME(0)),@s,@b,@conv,@n);
      SET IDENTITY_INSERT dbo.Bookings OFF;`);
  for (const s of opts.services ?? [{ pro: 1, price: 180 }]) {
    await pool.request().input('b', mssql.Int, id).input('p', mssql.Int, s.pro).input('e', mssql.Int, s.emp ?? null)
      .input('q', mssql.Decimal(10, 2), s.qty ?? 1).input('pr', mssql.Decimal(10, 2), s.price ?? 100)
      .query('INSERT dbo.BookingServices(BookingID,ProID,EmpID,Qty,Price) VALUES(@b,@p,@e,@q,@pr)');
  }
  return id;
}

const queue = () => listBookingQueueForBranch({ branchId: BRANCH, tenantId: T, viewerUserId: 7 });
const handoffRows = async (bookingId: number) => (await pool.request().input('b', mssql.Int, bookingId)
  .query('SELECT HandoffID,Status,EmpID,PayloadJson FROM dbo.TblBookingCashierHandoff WHERE BookingID=@b ORDER BY HandoffID')).recordset;

describe.skipIf(!enabled)('POS bookings queue in disposable SQL Server 2022', () => {
  beforeAll(async () => {
    const root = await new mssql.ConnectionPool(cfg('master')).connect();
    try {
      await root.request().query(`IF DB_ID(N'${DB}') IS NOT NULL THROW 51961,'POS_QUEUE_EPHEMERAL_DB_COLLISION',1; CREATE DATABASE ${DB};`);
    } finally { await root.close(); }
    pool = await new mssql.ConnectionPool(cfg(DB)).connect();
    pools.pool = pool;
    await pool.request().batch(`
      CREATE TABLE dbo.Location(LocationId INT IDENTITY PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,LegacyBranchId INT NOT NULL);
      CREATE TABLE dbo.TblEmp(EmpID INT PRIMARY KEY,EmpName NVARCHAR(100) NULL,TenantId UNIQUEIDENTIFIER NOT NULL,isActive BIT NOT NULL DEFAULT 1);
      CREATE TABLE dbo.TblClient(ClientID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,[Name] NVARCHAR(100) NULL,Mobile NVARCHAR(32) NULL,
        Phone NVARCHAR(32) NULL,BirthDate DATE NULL,Address NVARCHAR(200) NULL,RegisterDate DATE NULL,Notes NVARCHAR(200) NULL,
        CameFrom NVARCHAR(50) NULL,CameFromDetails NVARCHAR(200) NULL,ReferralCode NVARCHAR(60) NULL);
      CREATE TABLE dbo.TblPro(ProID INT PRIMARY KEY,ProName NVARCHAR(100) NULL,SPrice1 DECIMAL(10,2) NULL,Bonus DECIMAL(10,2) NULL,TenantId UNIQUEIDENTIFIER NOT NULL);
      CREATE TABLE dbo.Bookings(BookingID INT IDENTITY(1,1) PRIMARY KEY,ClientID INT NULL,AssignedEmpID INT NULL,BookingDate DATE NOT NULL,
        StartTime TIME(0) NOT NULL,EndTime TIME(0) NULL,Status NVARCHAR(30) NOT NULL DEFAULT 'pending',BranchID INT NOT NULL,Notes NVARCHAR(500) NULL,
        ConvertedInvID INT NULL,ConvertedInvType NVARCHAR(50) NULL);
      CREATE TABLE dbo.BookingServices(BookingServiceID INT IDENTITY(1,1) PRIMARY KEY,BookingID INT NOT NULL REFERENCES dbo.Bookings(BookingID),
        ProID INT NULL,EmpID INT NULL,Qty DECIMAL(10,2) NOT NULL DEFAULT 1,Price DECIMAL(10,2) NOT NULL DEFAULT 0);
      CREATE TABLE dbo.TblClientInventory(InventoryID INT IDENTITY(1,1) PRIMARY KEY,ClientID INT NOT NULL,ItemID INT NULL,Status NVARCHAR(20) NOT NULL,
        UsedBookingID INT NULL,UsedInvID INT NULL,UsedAt DATETIME NULL,ExpiresAt DATETIME NULL);
      CREATE TABLE dbo.TblLoyaltyStoreItem(ItemID INT PRIMARY KEY,NameAr NVARCHAR(100) NULL);
      CREATE TABLE dbo.TblBookingAddonTransferRequest(RequestID INT IDENTITY(1,1) PRIMARY KEY,BookingID INT NOT NULL,Status NVARCHAR(20) NOT NULL);
      CREATE TABLE dbo.TblinvServHead(invID INT NOT NULL,invType NVARCHAR(50) NOT NULL,ClientID INT NULL,BranchID INT NOT NULL,
        GrandTotal DECIMAL(10,2) NOT NULL,PayDue DECIMAL(10,2) NULL,Notes2 NVARCHAR(4000) NULL,PaymentMethodID INT NULL,
        invDate DATE NOT NULL,invTime NVARCHAR(20) NULL,PRIMARY KEY(invID,invType));
      CREATE TABLE dbo.TblinvServPayment(PayID INT IDENTITY(1,1) PRIMARY KEY,invID INT NOT NULL,invType NVARCHAR(50) NOT NULL,PayValue DECIMAL(10,2) NOT NULL,PaymentMethodID INT NULL);
      CREATE TABLE dbo.TblinvServDetail(DetID INT IDENTITY(1,1) PRIMARY KEY,invID INT NOT NULL,invType NVARCHAR(50) NOT NULL,ProID INT NOT NULL,EmpID INT NULL,Qty DECIMAL(10,2) NOT NULL);
    `);
    await pool.request().input('t', mssql.UniqueIdentifier, T).input('o', mssql.UniqueIdentifier, OTHER_T).query(`
      INSERT dbo.Location(TenantId,LegacyBranchId) VALUES(@t,1),(@t,2);
      INSERT dbo.TblLoyaltyStoreItem(ItemID,NameAr) VALUES(1,N'خصم 20% على الفيد');
      INSERT dbo.TblEmp(EmpID,EmpName,TenantId) VALUES(11,N'محمد',@t),(12,N'أحمد',@t),(99,N'غريب',@o);
      INSERT dbo.TblClient(ClientID,TenantId,[Name],Mobile,CameFrom,ReferralCode) VALUES
        (501,@t,N'كريم سمير',N'01000000001',N'referral_code',N'CUT-0123456789abcdef01234567'),
        (502,@t,N'عمر',N'01000000002',NULL,NULL),
        (503,@t,N'سامح',N'01000000003',NULL,NULL),
        (900,@o,N'عميل تينانت تاني',N'01000000009',NULL,NULL);
      INSERT dbo.TblPro(ProID,ProName,SPrice1,Bonus,TenantId) VALUES(1,N'فيد',180,10,@t),(2,N'دقن',70,5,@t),(3,N'فوطة سخنة',50,0,@t);
      -- Customer 501: last paid visit was by card (3), a later zero-total visit carries cash (1).
      INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,GrandTotal,PayDue,PaymentMethodID,invDate,invTime) VALUES
        (9001,N'مبيعات',501,1,250,0,3,'2026-11-01','12:00'),(9002,N'مبيعات',501,1,0,0,1,'2026-12-01','12:00');
    `);
  }, 120_000);

  afterAll(async () => { await pool?.close(); });

  it('lists this branch around now, ready first, and leaves out what cannot be charged', async () => {
    const ready = await booking({ offset: -20, services: [{ pro: 1, price: 180 }, { pro: 2, emp: 12, price: 70 }] });
    await pool.request().input('b', mssql.Int, ready)
      .query("INSERT dbo.TblClientInventory(ClientID,ItemID,Status,UsedBookingID) VALUES(501,1,'ACTIVE',@b)");
    const upcoming = await booking({ offset: 120, client: 502 });
    const cancelled = await booking({ offset: -10, status: 'cancelled' });
    const converted = await booking({ offset: -30, converted: 7777 });
    const otherBranch = await booking({ offset: -5, branch: 2 });
    const noBarber = await booking({ offset: -40, emp: null });
    const transfer = await booking({ offset: -50 });
    await pool.request().input('b', mssql.Int, transfer).query("INSERT dbo.TblBookingAddonTransferRequest(BookingID,Status) VALUES(@b,N'pending')");
    const old = await booking({ offset: -3 * 24 * 60 });
    const lastNight = await booking({ offset: -7 * 60 });
    const foreignBarber = await booking({ offset: -15, emp: 99 });

    const items = await queue();
    const ids = items.map((i) => i.bookingId);
    for (const gone of [cancelled, converted, otherBranch, old, lastNight, foreignBarber]) expect(ids).not.toContain(gone);
    expect(ids.slice(0, 4)).toEqual([ready, noBarber, transfer, upcoming]);

    const first = items.find((i) => i.bookingId === ready)!;
    expect(first).toMatchObject({
      timing: 'ready', clientName: 'كريم سمير', empName: 'محمد', services: ['فيد', 'دقن'], serviceCount: 2,
      bookedTotal: 250, heldVoucherCount: 1, heldVoucherLabel: 'خصم 20% على الفيد', hasReferralCode: true, blockedReason: null, handoffId: null,
    });
    expect(first.minutesFromNow).toBeGreaterThanOrEqual(-21);
    expect(first.minutesFromNow).toBeLessThanOrEqual(-19);
    expect(items.find((i) => i.bookingId === upcoming)).toMatchObject({ timing: 'upcoming', hasReferralCode: false, heldVoucherCount: 0, heldVoucherLabel: null });
    expect(items.find((i) => i.bookingId === noBarber)?.blockedReason).toBe('no_barber');
    expect(items.find((i) => i.bookingId === transfer)?.blockedReason).toBe('pending_transfer');
  });

  it('hides a booking the cashier already charged by hand, and keeps package bookings for the packages section', async () => {
    const id = await booking({ offset: -30, client: 503 });
    expect((await queue()).map((i) => i.bookingId)).toContain(id);
    const { date } = at(-30);
    await pool.request().input('d', mssql.Date, date).query(`
      INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,GrandTotal,PayDue,PaymentMethodID,invDate,invTime)
        VALUES(9050,N'مبيعات',503,1,180,0,1,@d,'12:00')`);
    expect((await queue()).map((i) => i.bookingId)).not.toContain(id);
    expect(await ensureCashierHandoffForBooking({ bookingId: id, branchId: BRANCH, tenantId: T }))
      .toEqual({ ok: false, error: 'paid_already' });
    const pkg = await booking({ offset: -12, client: 502, notes: '[groomPackage] packageId=3;packagePrice=1500;addons=-;required=1,2;total=1500' });
    expect((await queue()).find((i) => i.bookingId === pkg)?.blockedReason).toBe('package');
    expect(await ensureCashierHandoffForBooking({ bookingId: pkg, branchId: BRANCH, tenantId: T }))
      .toEqual({ ok: false, error: 'package' });
    expect(await handoffRows(id)).toHaveLength(0);
    expect(await handoffRows(pkg)).toHaveLength(0);
  });

  it('opens a booking as a ready cart with every service, the real barber per line, and the last payment method', async () => {
    const id = await booking({ offset: -10, services: [{ pro: 1 }, { pro: 2, emp: 12 }, { pro: 3 }] });
    const opened = await ensureCashierHandoffForBooking({ bookingId: id, branchId: BRANCH, tenantId: T });
    expect(opened).toMatchObject({ ok: true, created: true });
    if (!opened.ok) throw Error('not opened');
    const again = await ensureCashierHandoffForBooking({ bookingId: id, branchId: BRANCH, tenantId: T });
    expect(again).toEqual({ ok: true, handoffId: opened.handoffId, created: false });
    const rows = await handoffRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ Status: 'pending', EmpID: 11 });

    const claim = await claimHandoffForPos({ handoffId: opened.handoffId, branchId: BRANCH, tenantId: T, userId: 7 });
    expect(claim.ok).toBe(true);
    if (!claim.ok) throw Error('claim');
    expect(claim.lines.map((l) => [l.ProID, l.EmpID, Number(l.SPrice), l.Qty])).toEqual([
      [1, 11, 180, 1], [2, 12, 70, 1], [3, 11, 50, 1],
    ]);
    const extras = await readQueueClientExtras({ clientId: 501, tenantId: T });
    expect(extras.preferredPaymentMethodId).toBe(3);
    expect(extras.customer).toMatchObject({ ClientID: 501, ReferralCode: 'CUT-0123456789abcdef01234567', CameFrom: 'referral_code' });
    expect((await readQueueClientExtras({ clientId: 900, tenantId: T })).customer).toBeNull();
    expect((await readQueueClientExtras({ clientId: 502, tenantId: T })).preferredPaymentMethodId).toBeNull();

    const listed = (await queue()).find((i) => i.bookingId === id);
    expect(listed?.handoffId).toBe(opened.handoffId);
  });

  it('keeps a handoff the barber already sent', async () => {
    const id = await booking({ offset: -5, services: [{ pro: 1 }, { pro: 2 }] });
    const sent = await upsertEmployeeHandoff({ bookingId: id, empId: 11, tenantId: T, services: [{ proId: 1, qty: 1, source: 'booked' }] });
    expect(sent.ok).toBe(true);
    const opened = await ensureCashierHandoffForBooking({ bookingId: id, branchId: BRANCH, tenantId: T });
    expect(opened).toMatchObject({ ok: true, created: false, handoffId: sent.ok ? sent.handoffId : -1 });
    expect(await handoffRows(id)).toHaveLength(1);
  });

  it('makes one handoff when two cashiers tap the same booking at once', async () => {
    const id = await booking({ offset: -8 });
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      ensureCashierHandoffForBooking({ bookingId: id, branchId: BRANCH, tenantId: T })));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(new Set(results.map((r) => (r.ok ? r.handoffId : 0))).size).toBe(1);
    expect(await handoffRows(id)).toHaveLength(1);
  });

  it('refuses what cannot be opened', async () => {
    const other = await booking({ offset: -5, branch: 2 });
    const cancelled = await booking({ offset: -5, status: 'no_show' });
    const noClient = await booking({ offset: -5, client: null });
    const foreignClient = await booking({ offset: -5, client: 900 });
    const fractional = await booking({ offset: -5, services: [{ pro: 1, qty: 1.5 }] });
    const transfer = await booking({ offset: -5 });
    await pool.request().input('b', mssql.Int, transfer).query("INSERT dbo.TblBookingAddonTransferRequest(BookingID,Status) VALUES(@b,N'pending')");
    const open = (bookingId: number) => ensureCashierHandoffForBooking({ bookingId, branchId: BRANCH, tenantId: T });
    expect(await open(other)).toEqual({ ok: false, error: 'not_found' });
    expect(await open(cancelled)).toEqual({ ok: false, error: 'not_open' });
    expect(await open(noClient)).toEqual({ ok: false, error: 'no_client' });
    expect(await open(foreignClient)).toEqual({ ok: false, error: 'no_client' });
    expect(await open(fractional)).toEqual({ ok: false, error: 'no_services' });
    expect(await open(transfer)).toEqual({ ok: false, error: 'pending_transfer' });
    for (const id of [other, cancelled, noClient, foreignClient, fractional, transfer]) expect(await handoffRows(id)).toHaveLength(0);
  });

  it('leaves the queue once its paid invoice is linked, and cannot open again', async () => {
    const id = await booking({ offset: -25, services: [{ pro: 1 }, { pro: 2, emp: 12 }] });
    const opened = await ensureCashierHandoffForBooking({ bookingId: id, branchId: BRANCH, tenantId: T });
    if (!opened.ok) throw Error('open');
    await claimHandoffForPos({ handoffId: opened.handoffId, branchId: BRANCH, tenantId: T, userId: 7 });
    // The normal POS save writes the paid invoice with the handoff marker (cashier added a hot towel).
    await pool.request().input('h', mssql.NVarChar(200), `CUT_HANDOFF:${opened.handoffId}|`).query(`
      INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,GrandTotal,PayDue,Notes2,PaymentMethodID,invDate,invTime)
        VALUES(9100,N'مبيعات',501,1,300,0,@h,3,CAST(GETDATE() AS DATE),'13:00');
      INSERT dbo.TblinvServPayment(invID,invType,PayValue,PaymentMethodID) VALUES(9100,N'مبيعات',300,3);
      INSERT dbo.TblinvServDetail(invID,invType,ProID,EmpID,Qty) VALUES(9100,N'مبيعات',1,11,1),(9100,N'مبيعات',2,12,1),(9100,N'مبيعات',3,11,1);
    `);
    expect(await markHandoffCharged({ handoffId: opened.handoffId, branchId: BRANCH, tenantId: T, invId: 9100 })).toBe(true);
    const b = (await pool.request().input('b', mssql.Int, id).query('SELECT Status,ConvertedInvID FROM dbo.Bookings WHERE BookingID=@b')).recordset[0];
    expect(b).toMatchObject({ Status: 'completed', ConvertedInvID: 9100 });
    expect((await queue()).map((i) => i.bookingId)).not.toContain(id);
    expect(await ensureCashierHandoffForBooking({ bookingId: id, branchId: BRANCH, tenantId: T }))
      .toEqual({ ok: false, error: 'already_charged' });
  });
});
