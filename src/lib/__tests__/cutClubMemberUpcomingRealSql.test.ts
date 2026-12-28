import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import mssql from 'mssql';

// Disposable GitHub Actions SQL Server only. Never staging or production.
const enabled = process.env.CUT_CLUB_EPHEMERAL_SQL === '1'
  && process.env.CUT_CLUB_EPHEMERAL_HOST === '127.0.0.1'
  && process.env.CI === 'true';
const provider = vi.hoisted(() => ({ send: vi.fn(), verify: vi.fn() }));
vi.mock('@/lib/integrations/drvowaClient', () => ({
  sendDrvowaCutClubOtp: provider.send,
  verifyDrvowaCutClubOtp: provider.verify,
}));
let pool: mssql.ConnectionPool | null = null;
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: async () => {
    if (!pool) throw Error('ISOLATED_POOL_REQUIRED');
    return pool;
  },
}));
import { startCutClubOtp, verifyCutClubOtp, logoutCutClubSession } from '@/lib/cut-club/memberOtp';
import { GET } from '@/app/api/public/cut-club/booking/upcoming/route';

const tenant = '413d433e-f36b-1410-8820-009ec495c7e1';
const foreignTenant = '513d433e-f36b-1410-8820-009ec495c7e2';
const phone = '01011112222';
const bff = 'fixture-only-member-booking-bff-key-123456789012345';
let sessionToken = '';
let approved = false;
const request = (token: string) => GET(new NextRequest('https://fixture.example/api/public/cut-club/booking/upcoming', {
  headers: { authorization: 'Bearer ' + bff, 'x-cut-club-session': token },
}));

describe.skipIf(!enabled)('signed member upcoming actual disposable SQL acceptance', () => {
  beforeAll(async () => {
    const password = process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
    if (!password) throw Error('ISOLATED_PASSWORD_REQUIRED');
    pool = await new mssql.ConnectionPool({
      server: '127.0.0.1', port: 1433, database: 'last132_agent',
      user: 'drvo_agent', password, options: { encrypt: false, trustServerCertificate: true },
    }).connect();
    const proof = await pool.request().query<{ db: string; login: string }>('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
    if (proof.recordset[0]?.db !== 'last132_agent' || proof.recordset[0]?.login !== 'drvo_agent') throw Error('UNSAFE_DB_IDENTITY');
    approved = true;
    process.env.CUT_CLUB_MEMBER_WALLET_ENABLED = 'true';
    process.env.CUT_CLUB_AUTH_TENANT_ID = tenant;
    process.env.CUT_CLUB_AUTH_TENANT_CODE = 'CUT_SALON_TEST';
    process.env.CUT_CLUB_BFF_SHARED_KEY = bff;
    process.env.CUT_CLUB_AUTO_LINK_UNIQUE_PHONE_ENABLED = 'true';
    provider.send.mockImplementation(async () => ({
      challengeId: randomUUID(), status: 'SENT', expiresAtUtc: new Date(Date.now() + 240000).toISOString(), resendAfterSec: 60, idempotentReplay: false,
    }));
    provider.verify.mockImplementation(async (p: { phone: string; purpose: string }) => ({
      verified: true, phoneNormalized: p.phone, purpose: p.purpose,
    }));
    await pool.request().query(`
      CREATE TABLE dbo.TblBranch(BranchID INT PRIMARY KEY, BranchCode NVARCHAR(30), BranchName NVARCHAR(80), Address NVARCHAR(100), Phone NVARCHAR(30));
      CREATE TABLE dbo.Location(LocationId UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(), TenantId UNIQUEIDENTIFIER, LegacyBranchId INT, Status NVARCHAR(16));
      CREATE TABLE dbo.TblEmp(EmpID INT PRIMARY KEY, TenantId UNIQUEIDENTIFIER, EmpName NVARCHAR(80));
      CREATE TABLE dbo.TblPro(ProID INT PRIMARY KEY, TenantId UNIQUEIDENTIFIER, ProName NVARCHAR(80), ProNameAr NVARCHAR(80));
      CREATE TABLE dbo.Bookings(BookingID INT PRIMARY KEY, BookingCode NVARCHAR(32), BranchID INT, ClientID INT, AssignedEmpID INT,
        BookingDate DATE, StartTime TIME, EndTime TIME, Status NVARCHAR(24), Notes NVARCHAR(500), Source NVARCHAR(30), 
        PublicWorkDate DATE, PublicDayOffset TINYINT, AbsoluteStartUtc DATETIME2, AbsoluteEndUtc DATETIME2, CancelledAt DATETIME2 NULL);
      CREATE TABLE dbo.BookingServices(BookingID INT, ProID INT, Price DECIMAL(12,2), DurationMinutes INT);
      INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES
        (901,'${tenant}','${phone}',N'عميل اختبار الحجز'),
        (902,'${tenant}','01022223333',N'عميل محلي آخر'),
        (903,'${foreignTenant}','${phone}',N'عميل منشأة أخرى');
      INSERT dbo.TblBranch VALUES (901,'GLEEM','Gleem',NULL,NULL),(902,'CAMP_CAESAR','Camp Caesar',NULL,NULL),(903,'FOREIGN','Foreign',NULL,NULL);
      INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES
        ('${tenant}',901,'active'),('${tenant}',902,'active'),('${foreignTenant}',903,'active');
      INSERT dbo.TblEmp VALUES (901,'${tenant}',N'حلاق اختبار'),(903,'${foreignTenant}',N'حلاق آخر');
      INSERT dbo.TblPro VALUES (901,'${tenant}','Hair Cut',N'حلاقة شعر'),(902,'${tenant}','Service 2',N'خدمة 2'),
        (903,'${tenant}','Service 3',N'خدمة 3'),(904,'${tenant}','Service 4',N'خدمة 4');
      DECLARE @day DATE = CAST(DATEADD(DAY,1,SYSUTCDATETIME()) AS date);
      DECLARE @start DATETIME2 = DATEADD(DAY,1,SYSUTCDATETIME());
      DECLARE @end DATETIME2 = DATEADD(MINUTE,30,@start);
      INSERT dbo.Bookings VALUES
        (901,'BK-AAAA',901,901,901,@day,'10:00','10:30','confirmed',N'fixture private note','website',@day,0,@start,@end,NULL),
        (902,'BK-BBBB',902,901,901,@day,'11:00','11:30','pending',NULL,'website',@day,0,DATEADD(HOUR,1,@start),DATEADD(HOUR,1,@end),NULL),
        (903,'BK-CCCC',903,903,903,@day,'12:00','12:30','confirmed',NULL,'website',@day,0,@start,@end,NULL),
        (904,'BK-DDDD',901,902,901,@day,'12:00','12:30','confirmed',NULL,'website',@day,0,@start,@end,NULL),
        (905,'BK-EEEE',903,901,903,@day,'12:00','12:30','confirmed',NULL,'website',@day,0,@start,@end,NULL),
        (906,'BK-FFFF',901,901,901,@day,'13:00','13:30','completed',NULL,'website',@day,0,@start,@end,NULL);
      INSERT dbo.BookingServices VALUES (901,901,200,30),(901,902,25,10),(901,903,25,10),(901,904,50,10),(902,901,200,30),(902,902,NULL,NULL);
    `);
    const pending = await startCutClubOtp(phone, 'LOGIN');
    const auth = await verifyCutClubOtp(pending.pendingToken,'123456');
    expect(auth.status).toBe('ACTIVE');
    sessionToken = auth.sessionToken;
  });
  afterAll(async () => {
    if (pool) {
      // The runner's synthetic fixture tables are destroyed with its Docker SQL container.
      if (approved) await pool.request().query(`
        DELETE FROM dbo.CutClubCustomerSession WHERE AccountID IN (SELECT AccountID FROM dbo.CutClubMemberAccount WHERE LegacyClientID=901);
        DELETE FROM dbo.CutClubMemberAccessAudit WHERE AccountID IN (SELECT AccountID FROM dbo.CutClubMemberAccount WHERE LegacyClientID=901);
        DELETE FROM dbo.CutClubMemberAccount WHERE LegacyClientID=901;
        DELETE FROM dbo.TblClient WHERE ClientID IN(901,902,903,904);
      `);
      await pool.close();
      pool = null;
    }
  });
  it('uses real verified-session binding, tenant and exact ownership across both branches', async () => {
    const res = await request(sessionToken);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bookings.map((b: { code: string }) => b.code)).toEqual(['BK-AAAA','BK-BBBB']);
    expect(body.bookings[0].services).toHaveLength(4);
    expect(body.bookings[0]).toMatchObject({ serviceSubtotal: 300, priceBasis: 'BOOKING_SERVICE_SNAPSHOT', canCancel: false, canReschedule: false });
    expect(body.bookings[1].priceBasis).toBe('LEGACY_OR_INCOMPLETE');
    expect(body.bookings[0]).not.toHaveProperty('bookingId');
    expect(body.bookings[0]).not.toHaveProperty('notes');
    expect(body.meta).toEqual({ count: 2, hasMore: false });
  });
  it('refuses the read when a second same-tenant customer makes the link ambiguous', async () => {
    await pool!.request().query(`INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES(904,'${tenant}','${phone}',N'سجل مكرر')`);
    try {
      const res = await request(sessionToken);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, code: 'ACCOUNT_LINK_REQUIRED' });
    } finally {
      await pool!.request().query('DELETE FROM dbo.TblClient WHERE ClientID=904');
    }
  });
  it('rejects revoked session without returning appointments', async () => {
    await logoutCutClubSession(sessionToken);
    const res = await request(sessionToken);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, code: 'SESSION_REQUIRED' });
  });
});
