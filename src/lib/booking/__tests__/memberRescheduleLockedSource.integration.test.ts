import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';

const enabled = process.env.CI === 'true' && process.env.CUT_CLUB_EPHEMERAL_SQL === '1' &&
  process.env.CUT_CLUB_EPHEMERAL_HOST === '127.0.0.1';
let pool: mssql.ConnectionPool | null = null;
let competing: mssql.ConnectionPool | null = null;
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: async () => { throw Error('Locked source must not open a pool-side request'); },
}));
vi.mock('@/lib/integrations/drvowaClient', () => ({
  sendDrvowaCutClubOtp: vi.fn(), verifyDrvowaCutClubOtp: vi.fn(),
}));
import { digestToken } from '@/lib/cut-club/memberOtp';
import { readMemberRescheduleLockedSource } from '../memberRescheduleLockedSource';
import { claimMemberRescheduleReceipt } from '../memberRescheduleReceipt';
import { admitMemberRescheduleSource } from '../memberRescheduleAdmission';

const tenant = '413d433e-f36b-1410-8820-009ec495c7e1';
const foreign = '513d433e-f36b-1410-8820-009ec495c7e2';
const account = '613d433e-f36b-1410-8820-009ec495c7e3';
const liveToken = 'A'.repeat(43);
const revokedToken = 'B'.repeat(43);
const expiredToken = 'C'.repeat(43);
const code = 'BK-AAAABB';
const receiptCode = 'BK-FFFFFF';
const originalStart = Date.parse('2026-12-28T16:00:00Z');
const offer = { offerFingerprint: 'c'.repeat(64), branchCode: 'GLEEM', barberId: 9, workDate: '2026-12-28', dayOffset: 0 as const,
  startMs: Date.parse('2026-12-28T17:00:00Z'), endMs: Date.parse('2026-12-28T17:30:00Z') };
const key = 'receipt-request-000001';

async function inTransaction<T>(fn: (tx: mssql.Transaction) => Promise<T>, isolation = mssql.ISOLATION_LEVEL.SERIALIZABLE) {
  const tx = new mssql.Transaction(pool!);
  await tx.begin(isolation);
  try { return await fn(tx); } finally { await tx.rollback(); }
}

describe.skipIf(!enabled)('member move source evidence, disposable SQL only', () => {
  beforeAll(async () => {
    const password = process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
    if (!password || process.env.DB_SERVER || process.env.CLOUD_DB_SERVER) throw Error('UNSAFE_SQL_FIXTURE_ENV');
    const config: mssql.config = {
      server: '127.0.0.1', port: 1433, database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true },
      pool: { max: 2, min: 0, idleTimeoutMillis: 2000 },
    };
    pool = await new mssql.ConnectionPool(config).connect();
    competing = await new mssql.ConnectionPool(config).connect();
    for (const p of [pool, competing]) {
      const id = await p.request().query('SELECT DB_NAME() AS DbName, SUSER_SNAME() AS LoginName');
      expect(id.recordset[0]).toMatchObject({ DbName: 'last132_agent', LoginName: 'drvo_agent' });
    }
    await pool.request().query(`
      CREATE TABLE dbo.TblBranch(BranchID INT PRIMARY KEY, BranchCode NVARCHAR(32) NOT NULL);
      CREATE TABLE dbo.Location(LocationID UNIQUEIDENTIFIER NOT NULL DEFAULT NEWID() PRIMARY KEY,
        TenantId UNIQUEIDENTIFIER NOT NULL, LegacyBranchId INT NOT NULL, Status NVARCHAR(16) NOT NULL);
      CREATE TABLE dbo.Bookings(BookingID INT PRIMARY KEY, BookingCode NVARCHAR(32) NOT NULL,
        ClientID INT NOT NULL, BranchID INT NOT NULL, AssignedEmpID INT NOT NULL, Status NVARCHAR(30) NOT NULL,
        AbsoluteStartUtc DATETIME2(3) NULL, AbsoluteEndUtc DATETIME2(3) NULL,
        PublicWorkDate DATE NULL, PublicDayOffset TINYINT NULL, ConvertedInvID INT NULL,
        ConvertedInvType NVARCHAR(50) NULL, QueueTicketID INT NULL);
      CREATE TABLE dbo.BookingServices(BookingServiceID INT PRIMARY KEY, BookingID INT NOT NULL,
        ProID INT NOT NULL, EmpID INT NULL, Qty DECIMAL(10,2) NOT NULL, Price DECIMAL(10,2) NOT NULL,
        DurationMinutes INT NULL);
      CREATE INDEX IX_MemberMoveFixture_BookingServices ON dbo.BookingServices(BookingID);
      ALTER TABLE dbo.Bookings ADD BookingDate DATE NULL, StartTime TIME NULL, EndTime TIME NULL,
        Source NVARCHAR(30) NULL, Notes NVARCHAR(500) NULL, PublicCancelledAtUtc DATETIME2 NULL;
      CREATE TABLE dbo.TblinvServHead(BranchID INT,ClientID INT,invDate DATE,invType NVARCHAR(20));
      CREATE TABLE dbo.TblBookingCashierHandoff(BookingID INT);
      CREATE TABLE dbo.BookingOfferRedemption(BookingID INT);
      CREATE TABLE dbo.TblBookingAddonTransferRequest(BookingID INT);
      IF COL_LENGTH(N'dbo.TblClientInventory',N'UsedBookingID') IS NULL ALTER TABLE dbo.TblClientInventory ADD UsedBookingID INT NULL;
      CREATE TABLE dbo.TblPublicBookingRescheduleRequest(
        RescheduleRequestID BIGINT IDENTITY(1,1) PRIMARY KEY,
        IdempotencyKey NVARCHAR(128) NOT NULL UNIQUE, RequestFingerprint CHAR(64) NOT NULL,
        BookingCode NVARCHAR(32) NOT NULL, Status NVARCHAR(24) NOT NULL,
        ResponseJson NVARCHAR(MAX) NULL, LastErrorCode NVARCHAR(64) NULL,
        NotificationSent BIT NOT NULL DEFAULT(0), CreatedAt DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME(),
        CompletedAt DATETIME2(0) NULL);
      INSERT dbo.TblBranch VALUES (1,N'GLEEM'),(2,N'FOREIGN'),(3,N'INACTIVE');
      INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES
        ('${tenant}',1,N'active'),('${foreign}',2,N'active'),('${tenant}',3,N'inactive');
      INSERT dbo.Bookings VALUES
        (100,N'${code}',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (101,N'BK-BBBBBB',8,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (102,N'BK-CCCCCC',7,2,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (103,N'BK-DDDDDD',7,3,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (104,N'BK-EEEEEE',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (105,N'BK-EEEEEE',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (106,N'BK-FFFFFF',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL);
      INSERT dbo.BookingServices VALUES (1000,100,77,9,1,200,30),(1006,106,77,9,1,200,30);
      INSERT dbo.CutClubMemberAccount(AccountID,TenantId,PhoneNormalized,LegacyClientID,LinkStatus,
        LinkApprovedBy,LinkApprovedAtUtc,LinkProofType)
        VALUES ('${account}','${tenant}',N'201557994946',7,N'ACTIVE',1,SYSUTCDATETIME(),N'IN_PERSON_ID');
    `);
    await pool.request().input('live', mssql.Char(64), digestToken(liveToken))
      .input('revoked', mssql.Char(64), digestToken(revokedToken))
      .input('expired', mssql.Char(64), digestToken(expiredToken)).query(`
        INSERT dbo.CutClubCustomerSession(TokenDigest,TenantId,AccountID,ExpiresAtUtc,RevokedAtUtc) VALUES
          (@live,'${tenant}','${account}',DATEADD(HOUR,1,SYSUTCDATETIME()),NULL),
          (@revoked,'${tenant}','${account}',DATEADD(HOUR,1,SYSUTCDATETIME()),SYSUTCDATETIME()),
          (@expired,'${tenant}','${account}',DATEADD(HOUR,-1,SYSUTCDATETIME()),NULL);
      `);
  });

  afterAll(async () => { await competing?.close(); await pool?.close(); });

  it('binds verified owner and exact source + service rows on the caller transaction, without asserting write eligibility', async () => {
    const result = await inTransaction(tx => readMemberRescheduleLockedSource(tx, liveToken, code));
    expect(result).toMatchObject({
      owner: { tenantId: tenant, accountId: account, clientId: 7, active: true },
      booking: { bookingId: 100, branchId: 1, branchCode: 'GLEEM', status: 'confirmed' },
      serviceRows: [{ lineId: 1000, serviceId: 77, employeeId: 9, quantity: 1, price: 200, durationMinutes: 30 }],
      financialEligibility: 'unknown', linkedReservations: 'unknown',
    });
  });

  const binding={ sessionToken:liveToken,tenantId:tenant,accountId:account,clientId:7,phone:'01557994946' };
  async function coherentSource(tx:mssql.Transaction) {
    const start=new Date(Date.now()+86400000); start.setUTCSeconds(0,0);
    const end=new Date(start.getTime()+1800000);
    const cairo=(d:Date)=>{ const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d);
      const v=(k:string)=>p.find(x=>x.type===k)!.value; return {date:v('year')+'-'+v('month')+'-'+v('day'),time:v('hour')+':'+v('minute')}; };
    const a=cairo(start), b=cairo(end);
    await tx.request().input('start',mssql.DateTime2,start).input('end',mssql.DateTime2,end)
      .input('date',mssql.Date,a.date).input('s',mssql.NVarChar(5),a.time).input('e',mssql.NVarChar(5),b.time)
      .query("UPDATE dbo.Bookings SET AbsoluteStartUtc=@start,AbsoluteEndUtc=@end,BookingDate=@date,PublicWorkDate=@date,PublicDayOffset=0,StartTime=CONVERT(time,@s),EndTime=CONVERT(time,@e),Source=N'website' WHERE BookingID=100");
  }
  it('composes reviewed lifecycle admission and exact retained terms for a coherent regular source',async()=>{
    await inTransaction(async tx=>{
      await coherentSource(tx);
      const proved=await admitMemberRescheduleSource(tx,binding,code);
      expect(proved).toMatchObject({financialEligibility:'clear',linkedReservations:'clear',writeEligibility:'SCHEDULING_UNPROVEN',revision:{durationMinutes:30}});
    });
  });
  it('refuses linked offers, legacy rescheduled status and queued sources through shared admission',async()=>{
    for(const mutation of [
      'INSERT dbo.BookingOfferRedemption VALUES(100)',
      "UPDATE dbo.Bookings SET Status=N'rescheduled' WHERE BookingID=100",
      'UPDATE dbo.Bookings SET QueueTicketID=12 WHERE BookingID=100',
    ]) await inTransaction(async tx=>{
      await coherentSource(tx);
      await tx.request().query(mutation);
      await expect(admitMemberRescheduleSource(tx,binding,code)).rejects.toThrow();
    });
  });
  it.each(['BK-BBBBBB', 'BK-CCCCCC', 'BK-DDDDDD', 'BK-EEEEEE'])('rejects non-owned or unproven case %s', async other =>
    expect(await inTransaction(tx => readMemberRescheduleLockedSource(tx, liveToken, other))).toBeNull());

  it.each([revokedToken, expiredToken, null])('rejects inactive session', async token =>
    expect(await inTransaction(tx => readMemberRescheduleLockedSource(tx, token, code))).toBeNull());

  it('refuses a transaction without serializable isolation', async () =>
    expect(await inTransaction(tx => readMemberRescheduleLockedSource(tx, liveToken, code), mssql.ISOLATION_LEVEL.READ_COMMITTED)).toBeNull());

  it('holds a booking row update lock until caller rollback', async () => {
    await inTransaction(async tx => {
      expect(await readMemberRescheduleLockedSource(tx, liveToken, code)).not.toBeNull();
      const outsider = new mssql.Transaction(competing!);
      await outsider.begin();
      try {
        await expect(outsider.request().query(
          "SET LOCK_TIMEOUT 300; UPDATE dbo.Bookings SET Status=N'cancelled' WHERE BookingID=100;"
        )).rejects.toMatchObject({ number: 1222 });
      } finally { await outsider.rollback(); }
    });
    const actual = await pool!.request().query('SELECT Status FROM dbo.Bookings WHERE BookingID=100');
    expect(actual.recordset[0]?.Status).toBe('confirmed');
  });

  it('holds selected service rows against concurrent changes until rollback', async () => {
    await inTransaction(async tx => {
      expect(await readMemberRescheduleLockedSource(tx, liveToken, code)).not.toBeNull();
      const outsider = new mssql.Transaction(competing!);
      await outsider.begin();
      try {
        await expect(outsider.request().query(
          'SET LOCK_TIMEOUT 300; UPDATE dbo.BookingServices SET Price=1 WHERE BookingServiceID=1000;'
        )).rejects.toMatchObject({ number: 1222 });
      } finally { await outsider.rollback(); }
    });
    const actual = await pool!.request().query('SELECT Price FROM dbo.BookingServices WHERE BookingServiceID=1000');
    expect(Number(actual.recordset[0]?.Price)).toBe(200);
  });
  // Only this disposable fixture simulates a successful appointment mutation.
  // Production scheduling is NOT implemented by the receipt helper.
  async function syntheticMove(tx: mssql.Transaction) {
    await tx.request().input('start', mssql.DateTime2, new Date(offer.startMs))
      .input('end', mssql.DateTime2, new Date(offer.endMs))
      .query('UPDATE dbo.Bookings SET AbsoluteStartUtc=@start,AbsoluteEndUtc=@end WHERE BookingID=106');
  }
  async function receiptRows() {
    return (await pool!.request().query('SELECT Status,ResponseJson FROM dbo.TblPublicBookingRescheduleRequest')).recordset;
  }
  async function actualStart() {
    return new Date((await pool!.request().query('SELECT AbsoluteStartUtc AS Start FROM dbo.Bookings WHERE BookingID=106')).recordset[0].Start).getTime();
  }

  it('does not certify a receipt when the source has not changed to the exact approved target', async () => {
    await inTransaction(async tx => {
      const claim = await claimMemberRescheduleReceipt(tx, liveToken, receiptCode, key, offer);
      if (claim.kind !== 'claimed') throw Error('expected fresh receipt');
      await expect(claim.complete()).rejects.toThrow('MOVE_RESULT_NOT_PROVEN');
    });
    expect(await receiptRows()).toHaveLength(0);
    expect(await actualStart()).toBe(originalStart);
  });

  it('rolls back booking and completed receipt together and allows exact retry', async () => {
    await inTransaction(async tx => {
      const claim = await claimMemberRescheduleReceipt(tx, liveToken, receiptCode, key, offer);
      if (claim.kind !== 'claimed') throw Error('expected fresh receipt');
      await syntheticMove(tx);
      expect(await claim.complete()).toMatchObject({ bookingCode: receiptCode, ...{
        branchCode: offer.branchCode, barberId: offer.barberId, startMs: offer.startMs, endMs: offer.endMs,
      } });
    });
    expect(await receiptRows()).toHaveLength(0);
    expect(await actualStart()).toBe(originalStart);
    expect((await inTransaction(tx => claimMemberRescheduleReceipt(tx, liveToken, receiptCode, key, offer))).kind)
      .toBe('claimed');
    expect(await receiptRows()).toHaveLength(0);
  });

  it('commits one receipt with the actual synthetic move and replays only the exact request', async () => {
    const tx = new mssql.Transaction(pool!);
    await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const claim = await claimMemberRescheduleReceipt(tx, liveToken, receiptCode, key, offer);
      if (claim.kind !== 'claimed') throw Error('expected fresh receipt');
      await syntheticMove(tx);
      await claim.complete();
      await tx.commit();
    } catch (error) {
      try { await tx.rollback(); } catch { /* already closed */ }
      throw error;
    }
    expect(await actualStart()).toBe(offer.startMs);
    expect(await receiptRows()).toHaveLength(1);
    expect((await receiptRows())[0].Status).toBe('COMPLETED');
    const replay = await inTransaction(tx => claimMemberRescheduleReceipt(tx, liveToken, receiptCode, key, offer));
    expect(replay).toMatchObject({ kind: 'replay', receipt: { bookingCode: receiptCode, startMs: offer.startMs } });
    await expect(inTransaction(tx => claimMemberRescheduleReceipt(tx, liveToken, receiptCode, key, { ...offer, offerFingerprint: 'd'.repeat(64) })))
      .rejects.toThrow('IDEMPOTENCY_CONFLICT');
    await expect(inTransaction(tx => claimMemberRescheduleReceipt(tx, liveToken, code, key, offer)))
      .rejects.toThrow('IDEMPOTENCY_CONFLICT');
    await expect(inTransaction(tx => claimMemberRescheduleReceipt(tx, revokedToken, receiptCode, key, offer)))
      .rejects.toThrow('NOT_AUTHORIZED');
    expect(await receiptRows()).toHaveLength(1);
  });

  it('fails closed if the receipt table was not provisioned; no runtime DDL', async () => {
    await inTransaction(async tx => {
      await tx.request().query('DROP TABLE dbo.TblPublicBookingRescheduleRequest');
      await expect(claimMemberRescheduleReceipt(tx, liveToken, receiptCode, 'other-request-000002', offer))
        .rejects.toThrow('RECEIPT_SCHEMA_REQUIRED');
      const found = await tx.request().query("SELECT OBJECT_ID(N'dbo.TblPublicBookingRescheduleRequest',N'U') AS Existing");
      expect(found.recordset[0].Existing).toBeNull();
    });
    expect(await receiptRows()).toHaveLength(1);
  });

});
