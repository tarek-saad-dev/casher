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

const tenant = '413d433e-f36b-1410-8820-009ec495c7e1';
const foreign = '513d433e-f36b-1410-8820-009ec495c7e2';
const account = '613d433e-f36b-1410-8820-009ec495c7e3';
const liveToken = 'A'.repeat(43);
const revokedToken = 'B'.repeat(43);
const expiredToken = 'C'.repeat(43);
const code = 'BK-AAAABB';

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
      INSERT dbo.TblBranch VALUES (1,N'GLEEM'),(2,N'FOREIGN'),(3,N'INACTIVE');
      INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES
        ('${tenant}',1,N'active'),('${foreign}',2,N'active'),('${tenant}',3,N'inactive');
      INSERT dbo.Bookings VALUES
        (100,N'${code}',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (101,N'BK-BBBBBB',8,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (102,N'BK-CCCCCC',7,2,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (103,N'BK-DDDDDD',7,3,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (104,N'BK-EEEEEE',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (105,N'BK-EEEEEE',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL);
      INSERT dbo.BookingServices VALUES (1000,100,77,9,1,200,30);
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
});
