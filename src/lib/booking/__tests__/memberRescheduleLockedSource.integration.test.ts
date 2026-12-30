import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import mssql from 'mssql';
import {NextRequest} from 'next/server';
import {randomUUID} from 'node:crypto';
import {queueTicketDurationMigration} from '../../../../scripts/drvo/migrations/069-queue-ticket-duration';
import {queueLifecycleKnownTimingSql} from '@/lib/queue/lifecycleKnownTimingSql';

const enabled = process.env.CI === 'true' && process.env.CUT_CLUB_EPHEMERAL_SQL === '1' &&
  process.env.CUT_CLUB_EPHEMERAL_HOST === '127.0.0.1';
let pool: mssql.ConnectionPool | null = null;
let competing: mssql.ConnectionPool | null = null;
let allowFixturePool=false;
const scopedReleaseFixture=vi.hoisted(()=>({enabled:true}));
vi.mock('@/lib/booking/claims/cutScopedClaimsReleaseGate',()=>({cutScopedClaimsReleaseReady:()=>scopedReleaseFixture.enabled}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: async () => { if(allowFixturePool&&pool)return pool;throw Error('Locked source must not open a pool-side request'); },
}));
vi.mock('@/lib/integrations/drvowaClient', () => ({
  sendDrvowaCutClubOtp: vi.fn(), verifyDrvowaCutClubOtp: vi.fn(),
}));
import { digestToken } from '@/lib/cut-club/memberOtp';
import { readMemberRescheduleLockedSource } from '../memberRescheduleLockedSource';
import { claimMemberRescheduleReceipt } from '../memberRescheduleReceipt';
import { admitMemberRescheduleSource } from '../memberRescheduleAdmission';
import { moveRegularMemberBookingInTx,readRegularMemberRescheduleCapabilityInTx } from '@/lib/bookingRescheduleCore';
import { createLegacyWorkforceOccupancyAdapter } from '@/shared/workforce/internal/legacyAdapter';
import { createSchedulingPortHooks } from '@/apps/booking/internal/schedulingPortAdapter';
import type { BookingSchedulingPorts } from '@/apps/booking/public/ports';
import { publishPlatformOutboxEvent } from '@/platform/outbox/publisher';
import { businessDateTimeToEpochMs, shiftBusinessDate } from '@/lib/booking/domain/BusinessDate';
import { getCairoBusinessDate } from '@/lib/businessDate';
import { absoluteSlotStartsForInterval } from '../claims/slotClaimMath';
import { loadWorkingWindowsBatch } from '@/lib/availability/loadWorkingWindowsBatch';
import {readInstalledLegacyDayOffSchema} from '@/lib/availability/installedLegacyDayOffSchema';
import {buildQueueIntervalsForEmps} from '@/lib/queueEstimateEngine';
import { POST as rescheduleRoute } from '@/app/api/public/cut-club/booking/reschedule/route';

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
      CREATE TABLE dbo.BookingServices(BookingServiceID INT IDENTITY PRIMARY KEY, BookingID INT NOT NULL,
        ProID INT NOT NULL, EmpID INT NULL, Qty DECIMAL(10,2) NOT NULL, Price DECIMAL(10,2) NOT NULL,
        DurationMinutes INT NULL);
      CREATE INDEX IX_MemberMoveFixture_BookingServices ON dbo.BookingServices(BookingID);
      ALTER TABLE dbo.Bookings ADD BookingDate DATE NULL, StartTime TIME NULL, EndTime TIME NULL,
        Source NVARCHAR(30) NULL, Notes NVARCHAR(500) NULL, PublicCancelledAtUtc DATETIME2 NULL;
      CREATE TABLE dbo.TblinvServHead(BranchID INT,ClientID INT,invDate DATE,invType NVARCHAR(20),invID INT NULL,GrandTotal DECIMAL(10,2) NULL,PayDue DECIMAL(10,2) NULL,Notes2 NVARCHAR(500) NULL); CREATE TABLE dbo.TblinvServPayment(invID INT,invType NVARCHAR(20),PayValue DECIMAL(10,2)); CREATE TABLE dbo.TblinvServDetail(invID INT,invType NVARCHAR(20),ProID INT,EmpID INT,Qty DECIMAL(10,2));
      CREATE TABLE dbo.TblBookingCashierHandoff(HandoffID INT IDENTITY PRIMARY KEY,BookingID INT,Status NVARCHAR(20) NULL,BranchID INT,EmpID INT,TenantId NVARCHAR(100),PayloadJson NVARCHAR(MAX),ChargedInvID INT NULL,ChargedAt DATETIME2 NULL,LockedByUserID INT NULL,LockedAt DATETIME2 NULL,UpdatedAt DATETIME2 NULL);
      CREATE TABLE dbo.BookingOfferRedemption(BookingID INT);
      CREATE TABLE dbo.TblBookingAddonTransferRequest(BookingID INT,RequestID INT,StartAtUtc DATETIME2,EndAtUtc DATETIME2,AssignedEmpID INT,Status NVARCHAR(20),TenantId NVARCHAR(100),BranchID INT,OriginalEmpID INT,ProID INT,OperationalDate DATE,BookingServiceID INT,UpdatedAt DATETIME2);
      ALTER TABLE dbo.Bookings ADD UpdatedAt DATETIME2 NULL, CancelledAt DATETIME2 NULL, CancelReason NVARCHAR(500) NULL;
      ALTER TABLE dbo.TblBranch ADD IsActive BIT,PublicBookingEnabled BIT,LifecycleStatus NVARCHAR(30);
      CREATE TABLE dbo.QueueBookingSettings(BranchID INT,SalonName NVARCHAR(50),Timezone NVARCHAR(50),Currency NVARCHAR(10),BookingEnabled BIT,AllowSpecificBarber BIT,AllowNearestBarber BIT,DefaultMode NVARCHAR(30),SlotIntervalMinutes INT,MaxBookingDaysAhead INT,MinNoticeMinutes INT,DefaultServiceDurationMinutes INT,DefaultServiceMinutes INT);
      INSERT dbo.QueueBookingSettings VALUES(1,N'CUT Fixture',N'Africa/Cairo',N'EGP',1,1,1,N'specific',15,14,30,30,30),(0,N'Other fixture',N'Asia/Tokyo',N'JPY',0,0,0,N'nearest',30,1,120,90,90);
      ALTER TABLE dbo.QueueBookingSettings ADD QueuePrefix NVARCHAR(20) NULL,QueueStartNumber INT NULL; UPDATE dbo.QueueBookingSettings SET QueuePrefix=N'FIX',QueueStartNumber=1 WHERE BranchID=1; CREATE TABLE dbo.TblEmp(EmpID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER,EmpName NVARCHAR(80),Job NVARCHAR(50),isActive BIT,EmploymentType NVARCHAR(40),IsAttendanceExempt BIT,DefaultCheckInTime TIME,DefaultCheckOutTime TIME);
      INSERT dbo.TblEmp VALUES(9,'413d433e-f36b-1410-8820-009ec495c7e1',N'Kareem',N'Barber',1,N'full_time',0,'09:00','23:00');
      CREATE TABLE dbo.TblEmpServiceSettings(EmpID INT,ProID INT,IsActive BIT,DurationMinutes INT); CREATE TABLE dbo.TblEmpBranchAssignment(EmpID INT,BranchID INT,IsActive BIT,CanReceiveBookings BIT,EffectiveFrom DATE,EffectiveTo DATE NULL);
      INSERT dbo.TblEmpBranchAssignment VALUES(9,1,1,1,'2020-01-01',NULL);
      CREATE TABLE dbo.TblPro(ProID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER,ProName NVARCHAR(80),ProNameAr NVARCHAR(80),SPrice1 DECIMAL(12,2),DurationMinutes INT,isDeleted BIT,ProType NVARCHAR(20),CatID INT);
      CREATE TABLE dbo.TblCat(CatID INT,TenantId UNIQUEIDENTIFIER,CatName NVARCHAR(80),CatType NVARCHAR(20));
      INSERT dbo.TblCat VALUES(1,'413d433e-f36b-1410-8820-009ec495c7e1',N'Hair Cut',N'service');
      INSERT dbo.TblPro VALUES(77,'413d433e-f36b-1410-8820-009ec495c7e1',N'Hair Cut',N'حلاقة الشعر',200,30,0,N'service',1);
      CREATE TABLE dbo.TblEmpBranchWorkSchedule(ScheduleID INT IDENTITY PRIMARY KEY,EmpID INT,BranchID INT,DayOfWeek TINYINT,IsWorking BIT,StartTime TIME,EndTime TIME,IsActive BIT,EffectiveFrom DATE,EffectiveTo DATE NULL);
      INSERT dbo.TblEmpBranchWorkSchedule(EmpID,BranchID,DayOfWeek,IsWorking,StartTime,EndTime,IsActive,EffectiveFrom)
        SELECT 9,1,d,1,'09:00','23:00',1,'2020-01-01' FROM(VALUES(0),(1),(2),(3),(4),(5),(6))v(d);
      CREATE TABLE dbo.TblEmpTemporaryBranchTransfer(EmpID INT,FromBranchID INT,ToBranchID INT,WorkDate DATE,IsActive BIT,StartTime TIME,EndTime TIME);
      CREATE TABLE dbo.TblEmpWorkSchedule(EmpID INT,DayOfWeek TINYINT,IsWorkingDay BIT,StartTime TIME,EndTime TIME);
      CREATE TABLE dbo.TblEmpScheduleOverrides(OverrideID INT,EmpID INT,OverrideDate DATE,Type NVARCHAR(30),StartTime TIME,EndTime TIME,Reason NVARCHAR(100),IsActive BIT,CreatedAt DATETIME2,CreatedBy NVARCHAR(50));
      CREATE TABLE dbo.TblEmpAttendance(EmpID INT,WorkDate DATE,Status NVARCHAR(20),CheckInTime TIME,CheckOutTime TIME,ScheduledStartTime TIME,ScheduledEndTime TIME);
      CREATE TABLE dbo.TblEmpDayOff(EmpID INT,OffDate DATE,IsDeleted BIT);
      CREATE TABLE dbo.TblEmpDailyAdjustment(AdjustmentID INT,BranchID INT,EmpID INT,BusinessDate DATE,AdjustmentType NVARCHAR(40),ReasonCode NVARCHAR(40),ReasonText NVARCHAR(100),Source NVARCHAR(40),CreatedBy INT,CreatedAt DATETIME2,Version INT,IsActive BIT,CancelledAt DATETIME2);
      CREATE TABLE dbo.TblEmpDailyAdjustmentWindow(AdjustmentWindowID INT,AdjustmentID INT,StartTime TIME,EndTime TIME,EndDayOffset INT,SortOrder INT);
      CREATE TABLE dbo.TblBranchExceptionalHours(ExceptionID INT,BranchID INT,BusinessDate DATE,IsClosed BIT,OpenTime TIME,CloseTime TIME,EndDayOffset INT,IsActive BIT,CancelledAt DATETIME2);
      CREATE SEQUENCE dbo.FixtureQueueTicketId AS INT START WITH 10000 INCREMENT BY 1; CREATE TABLE dbo.QueueTickets(QueueTicketID INT DEFAULT NEXT VALUE FOR dbo.FixtureQueueTicketId,TicketCode NVARCHAR(32),TicketNumber INT,Status NVARCHAR(20),EmpID INT,ServiceStartedAt DATETIME2,EstimatedStartTime DATETIME2,QueueDate DATE,CreatedTime DATETIME2,DurationMinutes INT,BranchID INT NULL,BookingID INT NULL,ClientID INT NULL,CancelledAt DATETIME2 NULL,Notes NVARCHAR(500) NULL,UpdatedAt DATETIME2 NULL,CalledAt DATETIME2 NULL,ArrivedAt DATETIME2 NULL,ServiceEndedAt DATETIME2 NULL);
      ALTER TABLE dbo.QueueTickets ADD AnnouncedAt DATETIME2 NULL,TicketPrefix NVARCHAR(20),Source NVARCHAR(30),Priority INT,CreatedByUserID INT,EstimatedWaitMinutes INT,WaitingCountAtCreation INT; CREATE TABLE dbo.QueueTicketServices(QueueTicketID INT,DurationMinutes INT,ProID INT,ProName NVARCHAR(80),Qty DECIMAL(10,2),Price DECIMAL(10,2)); CREATE TABLE dbo.QueueTicketHistory(QueueTicketID INT,OldStatus NVARCHAR(30),NewStatus NVARCHAR(30),ActionType NVARCHAR(30),ActionByUserID INT,Notes NVARCHAR(500));
      CREATE TABLE dbo.TblBookingHold(HoldID BIGINT IDENTITY PRIMARY KEY,BranchID INT,EmpID INT,StartAt DATETIME2,EndAt DATETIME2,Status NVARCHAR(20),ExpiresAt DATETIME2,HoldKey NVARCHAR(200) UNIQUE,BusinessDate DATE,SessionKey NVARCHAR(120),ClientRequestId NVARCHAR(80),ConsumedAt DATETIME2,ReleasedAt DATETIME2);
      CREATE TABLE dbo.TblBookingSlotClaim(ClaimID BIGINT IDENTITY PRIMARY KEY,EmpID INT,BranchID INT,AbsoluteSlotStartUtc DATETIME2,ClaimType NVARCHAR(16),HoldToken NVARCHAR(80),BookingID INT,OwnerKey NVARCHAR(120),ExpiresAtUtc DATETIME2,CreatedAtUtc DATETIME2 DEFAULT SYSUTCDATETIME(),UNIQUE(EmpID,AbsoluteSlotStartUtc));
      IF OBJECT_ID(N'dbo.TenantAppEntitlement',N'U') IS NULL CREATE TABLE dbo.TenantAppEntitlement(TenantId UNIQUEIDENTIFIER,AppCode NVARCHAR(64),Status NVARCHAR(20),Source NVARCHAR(20),InstalledAt DATETIME2,DisabledAt DATETIME2);
      IF NOT EXISTS(SELECT 1 FROM dbo.TenantAppEntitlement WHERE AppCode=N'booking' AND TenantId='413d433e-f36b-1410-8820-009ec495c7e1') INSERT dbo.TenantAppEntitlement(TenantId,AppCode,Status,Source,InstalledAt) VALUES('413d433e-f36b-1410-8820-009ec495c7e1',N'booking',N'installed',N'fixture',SYSUTCDATETIME());
      UPDATE dbo.TenantAppEntitlement SET Status=N'installed' WHERE AppCode=N'booking' AND TenantId='413d433e-f36b-1410-8820-009ec495c7e1';
      IF OBJECT_ID(N'dbo.PlatformOutbox',N'U') IS NULL CREATE TABLE dbo.PlatformOutbox(Id BIGINT IDENTITY PRIMARY KEY,TenantId UNIQUEIDENTIFIER,AggregateType NVARCHAR(64),AggregateId NVARCHAR(128),EventType NVARCHAR(128),Payload NVARCHAR(MAX),IdempotencyKey NVARCHAR(256),CorrelationId NVARCHAR(128),OccurredAt DATETIME2,Status NVARCHAR(32),Attempts INT);
      IF COL_LENGTH(N'dbo.TblClientInventory',N'UsedBookingID') IS NULL ALTER TABLE dbo.TblClientInventory ADD UsedBookingID INT NULL;
      CREATE TABLE dbo.TblPublicBookingRescheduleRequest(
        RescheduleRequestID BIGINT IDENTITY(1,1) PRIMARY KEY,
        IdempotencyKey NVARCHAR(128) NOT NULL UNIQUE, RequestFingerprint CHAR(64) NOT NULL,
        BookingCode NVARCHAR(32) NOT NULL, Status NVARCHAR(24) NOT NULL,
        ResponseJson NVARCHAR(MAX) NULL, LastErrorCode NVARCHAR(64) NULL,
        NotificationSent BIT NOT NULL DEFAULT(0), CreatedAt DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME(),
        CompletedAt DATETIME2(0) NULL);
      INSERT dbo.TblBranch(BranchID,BranchCode,IsActive,PublicBookingEnabled,LifecycleStatus) VALUES (1,N'GLEEM',1,1,N'PUBLIC_LIVE'),(2,N'FOREIGN',1,1,N'PUBLIC_LIVE'),(3,N'INACTIVE',0,0,N'SETUP');
      INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES
        ('${tenant}',1,N'active'),('${foreign}',2,N'active'),('${tenant}',3,N'inactive');
      INSERT dbo.Bookings(BookingID,BookingCode,ClientID,BranchID,AssignedEmpID,Status,AbsoluteStartUtc,AbsoluteEndUtc,PublicWorkDate,PublicDayOffset,ConvertedInvID,ConvertedInvType,QueueTicketID) VALUES
        (100,N'${code}',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (101,N'BK-BBBBBB',8,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (102,N'BK-CCCCCC',7,2,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (103,N'BK-DDDDDD',7,3,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (104,N'BK-EEEEEE',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (105,N'BK-EEEEEE',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL),
        (106,N'BK-FFFFFF',7,1,9,N'confirmed','2026-12-28T16:00:00','2026-12-28T16:30:00','2026-12-28',0,NULL,NULL,NULL);
      SET IDENTITY_INSERT dbo.BookingServices ON; INSERT dbo.BookingServices(BookingServiceID,BookingID,ProID,EmpID,Qty,Price,DurationMinutes) VALUES (1000,100,77,9,1,200,30),(1006,106,77,9,1,200,30); SET IDENTITY_INSERT dbo.BookingServices OFF;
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
    for(const mutation of ["UPDATE dbo.Bookings SET Status=N'cancelled' WHERE BookingID=106","UPDATE dbo.BookingServices SET Price=199 WHERE BookingID=106"]){
      await inTransaction(async tx=>{
        await tx.request().query(mutation);
        await expect(claimMemberRescheduleReceipt(tx,liveToken,receiptCode,key,offer)).rejects.toThrow('REPLAY_STALE');
      });
    }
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

  const hooks=createSchedulingPortHooks({
    tenantId:tenant,actor:{actorType:'customer',actorId:account,tenantId:tenant,membershipId:null,viewLocationId:null},
    occupancy:createLegacyWorkforceOccupancyAdapter(tenant),
    publishOutbox:(tx,event)=>publishPlatformOutboxEvent(tx,{tenantId:tenant,...event}),
  } as BookingSchedulingPorts);
  async function prepareCanonicalMove(tx:mssql.Transaction) {
    const day=shiftBusinessDate(getCairoBusinessDate(),1);
    const startMs=businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'14:00',calendarDayOffset:0});
    await tx.request().input('day',mssql.Date,day).input('start',mssql.DateTime2,new Date(startMs)).input('end',mssql.DateTime2,new Date(startMs+1800000))
      .query("UPDATE dbo.Bookings SET BookingDate=@day,PublicWorkDate=@day,PublicDayOffset=0,StartTime='14:00',EndTime='14:30',AbsoluteStartUtc=@start,AbsoluteEndUtc=@end,Source=N'website' WHERE BookingID=100;DELETE FROM dbo.TblBookingSlotClaim WHERE BookingID=100");
    for(const ms of absoluteSlotStartsForInterval({startAt:new Date(startMs),endAt:new Date(startMs+1800000)})){
      await tx.request().input('slot',mssql.DateTime2,new Date(ms)).query("INSERT dbo.TblBookingSlotClaim(EmpID,BranchID,AbsoluteSlotStartUtc,ClaimType,BookingID) VALUES(9,1,@slot,N'BOOKING',100)");
    }
    const admitted=await admitMemberRescheduleSource(tx,binding,code);
    const targetStart=businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'15:00',calendarDayOffset:0});
    const approvedOffer={tenantId:tenant,accountId:account,clientId:7,bookingCode:code,sourceRevision:admitted.revision.sourceRevision,serviceTermsFingerprint:admitted.revision.serviceTermsFingerprint,branchCode:'GLEEM',barberId:9,workDate:day,time:'15:00',dayOffset:0 as const,startMs:targetStart,endMs:targetStart+1800000,expiresAtMs:Date.now()+240000};
    return {member:binding,bookingCode:code,requestKey:'canonical-move-000001',offerFingerprint:'e'.repeat(64),approvedOffer,schedulingPortHooks:hooks};
  }
  it('cold strict weekly read fails on missing canonical table without DDL or legacy fallback',async()=>{
    await inTransaction(async tx=>{
      await tx.request().query("DROP TABLE dbo.TblEmpBranchWorkSchedule; INSERT dbo.TblEmpWorkSchedule VALUES(9,0,1,'09:00','23:00')");
      await expect(loadWorkingWindowsBatch(tx as unknown as mssql.ConnectionPool,[9],0,{branchId:1,workDate:'2026-12-28',installedSchemaOnly:true})).rejects.toThrow();
      const schema=await tx.request().query("SELECT OBJECT_ID(N'dbo.TblEmpBranchWorkSchedule',N'U') AS id");
      expect(schema.recordset[0].id).toBeNull();
    });
  });
  it('runs actual canonical scheduler, claims, row writer and outbox in one transaction and rolls the entire move back',async()=>{
    process.env.BOOKING_V2_SLOT_CLAIMS_MODE='enforce';
    await inTransaction(async tx=>{
      const input=await prepareCanonicalMove(tx);
      const result=await moveRegularMemberBookingInTx(tx,input);
      expect(result).toMatchObject({replay:false,receipt:{bookingCode:code,startMs:input.approvedOffer.startMs}});
      const proof=await tx.request().query("SELECT Status,BookingID,AbsoluteStartUtc FROM dbo.Bookings WHERE BookingID=100; SELECT COUNT(*) n FROM dbo.PlatformOutbox WHERE AggregateId='100' AND EventType='booking.rescheduled';SELECT COUNT(*) n FROM dbo.TblPublicBookingRescheduleRequest WHERE BookingCode='"+code+"' AND Status='COMPLETED';");
      const sets=proof.recordsets as Array<Array<Record<string,unknown>>>;
      expect(sets[0][0]).toMatchObject({Status:'confirmed',BookingID:100});
      expect(sets[1][0].n).toBe(1);expect(sets[2][0].n).toBe(1);
    });
    const after=await pool!.request().query("SELECT COUNT(*) n FROM dbo.PlatformOutbox WHERE AggregateId='100';SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=100;");
    const sets=after.recordsets as Array<Array<Record<string,unknown>>>;
    expect(sets[0][0].n).toBe(0);expect(sets[1][0].n).toBe(0);
  });

  it('denies active hold at target and missing strict override schema without completing receipt',async()=>{
    for(const obstruction of ['hold','schema']){
      await inTransaction(async tx=>{
        const input=await prepareCanonicalMove(tx);
        if(obstruction==='schema')await tx.request().query('DROP TABLE dbo.TblEmpScheduleOverrides');
        else await tx.request().input('start',mssql.DateTime2,new Date(input.approvedOffer.startMs)).input('end',mssql.DateTime2,new Date(input.approvedOffer.endMs))
          .query("INSERT dbo.TblBookingHold(BranchID,EmpID,StartAt,EndAt,Status,ExpiresAt,HoldKey) VALUES(1,9,@start,@end,N'active',DATEADD(MINUTE,10,SYSUTCDATETIME()),N'fixture-other-hold')");
        await expect(moveRegularMemberBookingInTx(tx,input)).rejects.toThrow();
        const pending=await tx.request().query("SELECT COUNT(*) n FROM dbo.TblPublicBookingRescheduleRequest WHERE BookingCode='BK-AAAABB' AND Status='COMPLETED'");
        expect(pending.recordset[0].n).toBe(0);
        if(obstruction==='schema')expect((await tx.request().query("SELECT OBJECT_ID(N'dbo.TblEmpScheduleOverrides',N'U') id")).recordset[0].id).toBeNull();
      });
    }
  });
  it('commits exactly one canonical move under concurrent exact requests and durable replay',async()=>{
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    let input:Awaited<ReturnType<typeof prepareCanonicalMove>>;
    try{input=await prepareCanonicalMove(seed);await seed.commit();}catch(err){await seed.rollback();throw err;}
    const run=async(p:mssql.ConnectionPool,request=input)=>{
      const tx=new mssql.Transaction(p);await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
      try{const result=await moveRegularMemberBookingInTx(tx,request);await tx.commit();return result;}
      catch(err){try{await tx.rollback();}catch{}throw err;}
    };
    await expect(run(pool!,{...input,member:{...binding,accountId:'113d433e-f36b-1410-8820-009ec495c7e3'}})).rejects.toThrow('NOT_AUTHORIZED');
    const settled=await Promise.allSettled([run(pool!),run(competing!)]);
    expect(settled.some(r=>r.status==='fulfilled'&&!r.value.replay)).toBe(true);
    const replay=await run(pool!);expect(replay).toMatchObject({replay:true,receipt:{bookingCode:code,startMs:input.approvedOffer.startMs}});
    await expect(run(pool!,{...input,offerFingerprint:'f'.repeat(64)})).rejects.toThrow('IDEMPOTENCY_CONFLICT');
    const proof=await pool!.request().query("SELECT BookingID,Status,AbsoluteStartUtc FROM dbo.Bookings WHERE BookingID=100;SELECT COUNT(*) n FROM dbo.PlatformOutbox WHERE AggregateId='100' AND EventType='booking.rescheduled';SELECT COUNT(*) n FROM dbo.TblPublicBookingRescheduleRequest WHERE BookingCode='BK-AAAABB' AND Status='COMPLETED';SELECT AbsoluteSlotStartUtc FROM dbo.TblBookingSlotClaim WHERE BookingID=100 ORDER BY AbsoluteSlotStartUtc");
    const sets=proof.recordsets as Array<Array<Record<string,unknown>>>;
    expect(sets[0][0]).toMatchObject({BookingID:100,Status:'confirmed',AbsoluteStartUtc:new Date(input.approvedOffer.startMs)});
    expect(sets[1][0].n).toBe(1);expect(sets[2][0].n).toBe(1);
    expect(sets[3].map(r=>new Date(String(r.AbsoluteSlotStartUtc)).getTime())).toEqual(absoluteSlotStartsForInterval({startAt:new Date(input.approvedOffer.startMs),endAt:new Date(input.approvedOffer.endMs)}));
  },30000);

  it('signed route preview is read-only and confirmation uses exact real canonical transaction and replay',async()=>{
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    let input:Awaited<ReturnType<typeof prepareCanonicalMove>>;
    try{input=await prepareCanonicalMove(seed);await seed.commit();}catch(err){await seed.rollback();throw err;}
    const bff='fixture-only-member-booking-bff-key-123456789012345';
    const before=Number((await pool!.request().query("SELECT COUNT(*) n FROM dbo.PlatformOutbox WHERE AggregateId='100' AND EventType='booking.rescheduled'")).recordset[0].n);
    const request=(body:unknown,auth=bff,session=liveToken)=>rescheduleRoute(new NextRequest('https://fixture.example/api/public/cut-club/booking/reschedule',{method:'POST',headers:{authorization:'Bearer '+auth,'x-cut-club-session':session,'content-type':'application/json'},body:JSON.stringify(body)}));
    const preview={action:'preview',code,workDate:input.approvedOffer.workDate,time:'15:00',dayOffset:0};
    process.env.CUT_CLUB_BFF_SHARED_KEY=bff;
    process.env.SESSION_SECRET='fixture-only-explicit-signing-secret-00000';
    process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='false';
    allowFixturePool=true;
    try{
      expect((await request(preview)).status).toBe(503);
      process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='true';
      expect((await request(preview,'wrong-key')).status).toBe(401);
      expect((await request({...preview,tenantId:foreign})).status).toBe(400);
      expect((await request(preview,bff,revokedToken)).status).toBe(404);
      const p=await request(preview);expect(p.status).toBe(200);
      const body=await p.json();expect(body).toMatchObject({ok:true,preview:{code,time:'15:00',durationMinutes:30}});
      expect(JSON.stringify(body)).not.toContain(account);
      expect((await pool!.request().query("SELECT COUNT(*) n FROM dbo.PlatformOutbox WHERE AggregateId='100' AND EventType='booking.rescheduled'")).recordset[0].n).toBe(before);
      const confirm={action:'confirm',code,offerToken:body.preview.offerToken,requestId:randomUUID()};
      const result=await request(confirm);expect(result.status).toBe(200);expect(await result.json()).toMatchObject({ok:true,reschedule:{code,status:'confirmed',time:'15:00',idempotentReplay:false}});
      const replay=await request(confirm);expect(replay.status).toBe(200);expect(await replay.json()).toMatchObject({reschedule:{idempotentReplay:true}});
      const proof=await pool!.request().query("SELECT COUNT(*) n FROM dbo.PlatformOutbox WHERE AggregateId='100' AND EventType='booking.rescheduled'");
      expect(proof.recordset[0].n).toBe(before+1);
      const secondPreview=await request({...preview,time:'16:00'});expect(secondPreview.status).toBe(200);
      const secondBody=await secondPreview.json(),secondConfirm={...confirm,requestId:randomUUID(),offerToken:secondBody.preview.offerToken};
      expect((await request(secondConfirm)).status).toBe(200);
      const stale=await request(confirm);expect(stale.status).toBe(409);expect(await stale.json()).toMatchObject({code:'RESCHEDULE_REFRESH_REQUIRED'});
      const newer=await pool!.request().query("SELECT CONVERT(varchar(5),StartTime,108) AS t FROM dbo.Bookings WHERE BookingID=100;SELECT COUNT(*) n FROM dbo.PlatformOutbox WHERE AggregateId='100' AND EventType='booking.rescheduled'");
      const sets=newer.recordsets as Array<Array<Record<string,unknown>>>;
      expect(sets[0][0].t).toBe('16:00');expect(sets[1][0].n).toBe(before+2);

    }finally{allowFixturePool=false;process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='false';}
  },30000);

  it('bounded source capability is false unless signed scope, installed feature, lifecycle and current claims are proved',async()=>{
    process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='false';
    try{
      await inTransaction(async tx=>{
        await prepareCanonicalMove(tx);
        expect(await readRegularMemberRescheduleCapabilityInTx(tx,binding,code)).toBe(false);
        process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='true';
        expect(await readRegularMemberRescheduleCapabilityInTx(tx,binding,code)).toBe(true);
        expect(await readRegularMemberRescheduleCapabilityInTx(tx,binding,code,100)).toBe(true);
        expect(await readRegularMemberRescheduleCapabilityInTx(tx,binding,code,101)).toBe(false);
        expect(await readRegularMemberRescheduleCapabilityInTx(tx,{...binding,sessionToken:revokedToken},code)).toBe(false);
        await tx.request().query("DELETE FROM dbo.TblBookingSlotClaim WHERE BookingID=100");
        expect(await readRegularMemberRescheduleCapabilityInTx(tx,binding,code)).toBe(false);
      });
      await inTransaction(async tx=>{
        await prepareCanonicalMove(tx);
        await tx.request().query('INSERT dbo.BookingOfferRedemption VALUES(100)');
        expect(await readRegularMemberRescheduleCapabilityInTx(tx,binding,code)).toBe(false);
      });
    }finally{process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='false';}
  });

  it('capability lock contention fails closed promptly and restores SQL lock timeout',async()=>{
    console.info('fixture contention: seed begin');
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    try{await prepareCanonicalMove(seed);await seed.commit();}catch(err){await seed.rollback();throw err;}
    console.info('fixture contention: seed committed');
    const outsider=new mssql.Transaction(competing!);await outsider.begin();
    try{
      await outsider.request().query("SET LOCK_TIMEOUT 2000; UPDATE dbo.Bookings SET Status=N'confirmed' WHERE BookingID=100");
      console.info('fixture contention: competing row locked');
      process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='true';
      await inTransaction(async tx=>{
        console.info('fixture contention: capability begin');
        const start=Date.now();
        expect(await readRegularMemberRescheduleCapabilityInTx(tx,binding,code)).toBe(false);
        console.info('fixture contention: capability returned');
        expect(Date.now()-start).toBeLessThan(3000);
        const setting=await tx.request().query('SELECT @@LOCK_TIMEOUT AS LockTimeout');
        expect(setting.recordset[0].LockTimeout).toBe(-1);
      });
    }finally{process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='false';try{await outsider.request().query('SET LOCK_TIMEOUT -1');}finally{await outsider.rollback();}console.info('fixture contention: competitor released');}
  },15000);

  async function omitLegacyStorage(tx:mssql.Transaction){
    await tx.request().query('DROP TABLE dbo.QueueTicketServices; DROP TABLE dbo.TblEmpDayOff');
  }
  async function queueSnapshot(tx:mssql.Transaction,input:Awaited<ReturnType<typeof prepareCanonicalMove>>,dur:number|null,startMs:number,status='waiting'){
    await tx.request().input('day',mssql.Date,input.approvedOffer.workDate).input('est',mssql.DateTime2,new Date(startMs)).input('dur',mssql.Int,dur).input('status',mssql.NVarChar(20),status)
      .query("INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime,DurationMinutes) VALUES(700,N'FIX-Q',1,@status,9,@est,@day,SYSUTCDATETIME(),@dur)");
  }
  it('registered 069 owned transaction preserves exact session settings on success and incompatible error',async()=>{
    const dedicated=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',
      password:process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD!,options:{encrypt:false,trustServerCertificate:true},pool:{max:1,min:0}}).connect();
    const ctx={pool:dedicated,database:'last132_agent',appCommitSha:null};
    const options=async()=>(await dedicated.request().query('SELECT @@SPID AS spid,@@OPTIONS & 16896 AS settings,@@TRANCOUNT AS txCount')).recordset[0];
    try{
      const identity=await dedicated.request().query('SELECT DB_NAME() AS db,SUSER_SNAME() AS login');
      expect(identity.recordset[0]).toMatchObject({db:'last132_agent',login:'drvo_agent'});
      for(const value of ['OFF','ON']){
        await dedicated.request().batch('SET XACT_ABORT '+value+'; SET NOCOUNT '+value+';');
        const before=await options();expect(before.settings).toBe(value==='ON'?16896:0);
        expect((await queueTicketDurationMigration.verify(ctx)).ok).toBe(true);
        await queueTicketDurationMigration.apply(ctx);
        expect(await options()).toEqual(before);
        expect((await queueTicketDurationMigration.verify(ctx)).ok).toBe(true);
        await dedicated.request().batch('ALTER TABLE dbo.QueueTickets ALTER COLUMN DurationMinutes nvarchar(10) NULL');
        try{
          expect((await queueTicketDurationMigration.verify(ctx)).ok).toBe(false);
          await expect(queueTicketDurationMigration.apply(ctx)).rejects.toThrow('Queue duration schema incompatible');
          expect(await options()).toEqual(before);
          expect((await queueTicketDurationMigration.verify(ctx)).ok).toBe(false);
          const proof=await dedicated.request().query("SELECT t.name AS typeName FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID(N'dbo.QueueTickets',N'U') AND c.name=N'DurationMinutes'");
          expect(proof.recordset[0].typeName).toBe('nvarchar');
        }finally{await dedicated.request().batch('ALTER TABLE dbo.QueueTickets ALTER COLUMN DurationMinutes int NULL');}
      }
    }finally{await dedicated.close();}
  },15000);
  it('registered 069 nullable queue duration schema preserves historical unknowns and strict read uses only proven new duration',async()=>{
    await inTransaction(async tx=>{
      await omitLegacyStorage(tx);
      const input=await prepareCanonicalMove(tx);
      const startMs=input.approvedOffer.startMs-60*60000;
      await tx.request().query('ALTER TABLE dbo.QueueTickets DROP COLUMN DurationMinutes');
      await tx.request().input('day',mssql.Date,input.approvedOffer.workDate).input('est',mssql.DateTime2,new Date(startMs))
        .query("INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime) VALUES(699,N'FIX-OLD',1,N'waiting',9,@est,@day,SYSUTCDATETIME())");
      const ctx={pool:tx as unknown as mssql.ConnectionPool,database:'last132_agent',appCommitSha:null};
      expect((await queueTicketDurationMigration.verify(ctx)).ok).toBe(false);
      await tx.request().batch('SET XACT_ABORT ON; SET NOCOUNT ON;');
      const opts=await tx.request().query('SELECT @@OPTIONS & 16896 AS settings,@@TRANCOUNT AS txCount');
      expect(opts.recordset[0]).toMatchObject({settings:16896,txCount:1});
      await queueTicketDurationMigration.apply(ctx);await queueTicketDurationMigration.apply(ctx);
      expect((await tx.request().query('SELECT @@OPTIONS & 16896 AS settings,@@TRANCOUNT AS txCount')).recordset).toEqual(opts.recordset);
      await tx.request().batch('SET XACT_ABORT OFF; SET NOCOUNT OFF;');
      expect((await queueTicketDurationMigration.verify(ctx)).ok).toBe(true);
      const schema=await tx.request().query("SELECT c.is_nullable,c.default_object_id,t.name AS typeName FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID(N'dbo.QueueTickets',N'U') AND c.name=N'DurationMinutes'");
      expect(schema.recordset).toEqual([{is_nullable:true,default_object_id:0,typeName:'int'}]);
      expect((await tx.request().query('SELECT DurationMinutes FROM dbo.QueueTickets WHERE QueueTicketID=699')).recordset[0].DurationMinutes).toBeNull();
      const strict=()=>buildQueueIntervalsForEmps(tx as unknown as mssql.ConnectionPool,[9],input.approvedOffer.workDate,new Date(),999,{failHard:true,installedSchemaOnly:true});
      await expect(strict()).rejects.toThrow('QUEUE_DURATION_UNPROVEN');
      await tx.request().query('UPDATE dbo.QueueTickets SET DurationMinutes=0 WHERE QueueTicketID=699');
      await expect(strict()).rejects.toThrow('QUEUE_DURATION_UNPROVEN');
      // Synthetic fixture closes old ticket; historical production rows are never rewritten.
      await tx.request().query("UPDATE dbo.QueueTickets SET DurationMinutes=NULL,Status=N'completed' WHERE QueueTicketID=699");
      const plan=await tx.request().query('SELECT SUM(DurationMinutes) AS duration FROM dbo.TblPro WHERE ProID=77');
      const computed=plan.recordset[0].duration;expect(computed).toBe(30);
      await queueSnapshot(tx,input,computed,startMs);
      const rows=await tx.request().query('SELECT QueueTicketID,DurationMinutes FROM dbo.QueueTickets WHERE QueueTicketID IN(699,700) ORDER BY QueueTicketID');
      expect(rows.recordset).toEqual([{QueueTicketID:699,DurationMinutes:null},{QueueTicketID:700,DurationMinutes:computed}]);
      const intervals=(await strict()).get(9)??[];
      expect(intervals).toHaveLength(1);expect(intervals[0].end.getTime()-intervals[0].start.getTime()).toBe(computed*60000);
    });
  });
  it('legacy lifecycle timing backfill never populates unknown historical duration or invents an end time',async()=>{
    await inTransaction(async tx=>{
      await tx.request().query(`
        ALTER TABLE dbo.QueueTickets ADD ExpectedStartAt DATETIME2 NULL,ExpectedEndAt DATETIME2 NULL,
          LastStatusChangedAt DATETIME2 NULL;
        INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime,DurationMinutes)
          VALUES(701,N'FIX-UNKNOWN',1,N'completed',9,'2026-12-28T10:00:00','2026-12-28','2026-12-28T09:30:00',NULL),
                (702,N'FIX-KNOWN',2,N'completed',9,'2026-12-28T11:00:00','2026-12-28','2026-12-28T10:30:00',40);
      `);
      await tx.request().query(queueLifecycleKnownTimingSql);
      const r=await tx.request().query("SELECT QueueTicketID,DurationMinutes,ExpectedStartAt,ExpectedEndAt,LastStatusChangedAt FROM dbo.QueueTickets WHERE QueueTicketID IN(701,702) ORDER BY QueueTicketID");
      expect(r.recordset[0]).toMatchObject({QueueTicketID:701,DurationMinutes:null,ExpectedEndAt:null});
      expect(r.recordset[0].ExpectedStartAt.toISOString()).toBe('2026-12-28T10:00:00.000Z');expect(r.recordset[0].LastStatusChangedAt.toISOString()).toBe('2026-12-28T09:30:00.000Z');
      expect(r.recordset[1]).toMatchObject({QueueTicketID:702,DurationMinutes:40});
      expect(r.recordset[1].ExpectedEndAt.toISOString()).toBe('2026-12-28T11:40:00.000Z');
    });
  });
  it('registered 069 queue duration refuses incompatible existing column without changing it',async()=>{
    await inTransaction(async tx=>{
      await tx.request().query('ALTER TABLE dbo.QueueTickets ALTER COLUMN DurationMinutes nvarchar(10) NULL');
      const ctx={pool:tx as unknown as mssql.ConnectionPool,database:'last132_agent',appCommitSha:null};
      expect((await queueTicketDurationMigration.verify(ctx)).ok).toBe(false);
      await tx.request().batch('SET XACT_ABORT OFF; SET NOCOUNT OFF;');
      const opts=await tx.request().query('SELECT @@OPTIONS & 16896 AS settings,@@TRANCOUNT AS txCount');
      expect(opts.recordset[0]).toMatchObject({settings:0,txCount:1});
      await expect(queueTicketDurationMigration.apply(ctx)).rejects.toThrow('Queue duration schema incompatible');
      expect((await tx.request().query('SELECT @@OPTIONS & 16896 AS settings,@@TRANCOUNT AS txCount')).recordset).toEqual(opts.recordset);
      expect((await queueTicketDurationMigration.verify(ctx)).ok).toBe(false);
      const proof=await tx.request().query("SELECT t.name AS typeName FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id WHERE c.object_id=OBJECT_ID(N'dbo.QueueTickets',N'U') AND c.name=N'DurationMinutes'");
      expect(proof.recordset[0].typeName).toBe('nvarchar');
    });
  });
  it('strict actual move accepts proved absent legacy objects and valid authoritative ticket head duration without creating tables',async()=>{
    process.env.BOOKING_V2_SLOT_CLAIMS_MODE='enforce';
    await inTransaction(async tx=>{
      await omitLegacyStorage(tx);
      const input=await prepareCanonicalMove(tx);
      await queueSnapshot(tx,input,30,input.approvedOffer.startMs-180*60000);
      expect(await moveRegularMemberBookingInTx(tx,{...input,requestKey:randomUUID()})).toMatchObject({replay:false,receipt:{startMs:input.approvedOffer.startMs}});
      const absent=await tx.request().query("SELECT OBJECT_ID(N'dbo.QueueTicketServices') q,OBJECT_ID(N'dbo.TblEmpDayOff') d");
      expect(absent.recordset[0]).toMatchObject({q:null,d:null});
    });
  });
  it('strict actual move blocks the full stored queue duration even without optional detail, never substitutes default duration',async()=>{
    await inTransaction(async tx=>{
      await omitLegacyStorage(tx);
      const input=await prepareCanonicalMove(tx);
      await queueSnapshot(tx,input,90,input.approvedOffer.startMs-60*60000);
      await expect(moveRegularMemberBookingInTx(tx,{...input,requestKey:randomUUID()})).rejects.toMatchObject({code:'SCHEDULE_CONFLICT',conflict:{type:'queue'}});
      const completed=await tx.request().query("SELECT COUNT(*) n FROM dbo.TblPublicBookingRescheduleRequest WHERE IdempotencyKey LIKE N'member-reschedule-v1:%' AND BookingCode='BK-AAAABB' AND Status='PENDING'");
      // The fixture may have a same-key historical completed receipt. Use a fresh
      // request in these tests so the actual proposed move reaches canonical scheduling.
      expect(completed.recordset[0].n).toBe(1);
      const absent=await tx.request().query("SELECT OBJECT_ID(N'dbo.QueueTicketServices') q,OBJECT_ID(N'dbo.TblEmpDayOff') d");
      expect(absent.recordset[0]).toMatchObject({q:null,d:null});
    });
  });
  it.each([null,0])('strict actual move refuses active ticket with unproven duration %s',async dur=>{
    await inTransaction(async tx=>{
      await omitLegacyStorage(tx);
      const input=await prepareCanonicalMove(tx);
      await queueSnapshot(tx,input,dur,input.approvedOffer.startMs);
      await expect(moveRegularMemberBookingInTx(tx,{...input,requestKey:randomUUID()})).rejects.toThrow('QUEUE_DURATION_UNPROVEN');
    });
  });
  it.each(['DayOff','Excused','unknown'])('strict actual move refuses explicit or ambiguous attendance %s when optional day-off table absent',async status=>{
    await inTransaction(async tx=>{
      await omitLegacyStorage(tx);
      const input=await prepareCanonicalMove(tx);
      await tx.request().input('day',mssql.Date,input.approvedOffer.workDate).input('status',mssql.NVarChar(20),status)
        .query('INSERT dbo.TblEmpAttendance(EmpID,WorkDate,Status) VALUES(9,@day,@status)');
      await expect(moveRegularMemberBookingInTx(tx,{...input,requestKey:randomUUID()})).rejects.toThrow();
    });
  });
  it('strict source rejects partially installed legacy day-off object and missing authoritative queue duration without repair',async()=>{
    for(const change of [
      'DROP TABLE dbo.TblEmpDayOff; CREATE TABLE dbo.TblEmpDayOff(EmpID INT)',
      'ALTER TABLE dbo.QueueTickets DROP COLUMN DurationMinutes',
    ])await inTransaction(async tx=>{
      const input=await prepareCanonicalMove(tx);
      await tx.request().query(change);
      await expect(moveRegularMemberBookingInTx(tx,{...input,requestKey:randomUUID()})).rejects.toThrow('SCHEDULE_SCHEMA_UNPROVEN');
    });
  });

  it('strict member scheduling includes arrived tickets and denies unresolved stale active timing',async()=>{
    await inTransaction(async tx=>{
      await omitLegacyStorage(tx);
      const input=await prepareCanonicalMove(tx);
      await queueSnapshot(tx,input,90,input.approvedOffer.startMs-60*60000,'arrived');
      await expect(moveRegularMemberBookingInTx(tx,{...input,requestKey:randomUUID()})).rejects.toMatchObject({code:'SCHEDULE_CONFLICT',conflict:{type:'queue'}});
    });
    await inTransaction(async tx=>{
      await omitLegacyStorage(tx);
      const input=await prepareCanonicalMove(tx);
      await queueSnapshot(tx,input,30,Date.now()-180*60000,'waiting');
      await expect(moveRegularMemberBookingInTx(tx,{...input,requestKey:randomUUID()})).rejects.toThrow('QUEUE_DURATION_UNPROVEN');
    });
  });

  it('strict member scheduling denies duplicate attendance ambiguity without legacy day-off storage',async()=>{
    await inTransaction(async tx=>{
      await omitLegacyStorage(tx);
      const input=await prepareCanonicalMove(tx);
      await tx.request().input('day',mssql.Date,input.approvedOffer.workDate)
        .query("INSERT dbo.TblEmpAttendance(EmpID,WorkDate,Status) VALUES(9,@day,N'Present'),(9,@day,N'DayOff')");
      await expect(moveRegularMemberBookingInTx(tx,{...input,requestKey:randomUUID()})).rejects.toThrow('SCHEDULE_SCHEMA_UNPROVEN');
    });
  });

  it('strict queue read refuses unresolved overdue in_service rather than dropping its elapsed stored interval',async()=>{
    await inTransaction(async tx=>{
      await omitLegacyStorage(tx);
      const input=await prepareCanonicalMove(tx);
      const startMs=input.approvedOffer.startMs-60*60000;
      await queueSnapshot(tx,input,30,startMs,'in_service');
      await tx.request().input('start',mssql.DateTime2,new Date(startMs)).query('UPDATE dbo.QueueTickets SET ServiceStartedAt=@start WHERE QueueTicketID=700');
      await expect(buildQueueIntervalsForEmps(tx as unknown as mssql.ConnectionPool,[9],input.approvedOffer.workDate,new Date(input.approvedOffer.startMs),30,{failHard:true,installedSchemaOnly:true}))
        .rejects.toThrow('QUEUE_DURATION_UNPROVEN');
    });
  });
  it('a low-privilege object-specific metadata DENY cannot be mistaken for absent legacy table',async()=>{
    await inTransaction(async tx=>{
      // Synthetic disposable SQL principals only, rolled back with this transaction.
      await tx.request().batch("CREATE USER [fixture_hidden_dayoff] WITHOUT LOGIN; GRANT VIEW DEFINITION TO [fixture_hidden_dayoff]; DENY VIEW DEFINITION ON OBJECT::dbo.TblEmpDayOff TO [fixture_hidden_dayoff]; EXECUTE AS USER=N'fixture_hidden_dayoff'");
      try{
        const p=await tx.request().query("SELECT USER_NAME() AS principal,OBJECT_ID(N'dbo.TblEmpDayOff') AS objectId");
        expect(p.recordset[0]).toMatchObject({principal:'fixture_hidden_dayoff',objectId:null});
        await expect(readInstalledLegacyDayOffSchema(tx)).rejects.toThrow('SCHEDULE_SCHEMA_UNPROVEN');
      }finally{await tx.request().batch('REVERT');}
    });
  });
  it('metadata-aware principal with role-level object DENY never produces absent proof',async()=>{
    await inTransaction(async tx=>{
      await tx.request().batch("CREATE USER [fixture_hidden_role_member] WITHOUT LOGIN; CREATE ROLE [fixture_hidden_role]; ALTER ROLE [fixture_hidden_role] ADD MEMBER [fixture_hidden_role_member]; GRANT VIEW DEFINITION TO [fixture_hidden_role_member]; GRANT VIEW SECURITY DEFINITION TO [fixture_hidden_role_member]; DENY VIEW DEFINITION ON OBJECT::dbo.TblEmpDayOff TO [fixture_hidden_role]; EXECUTE AS USER=N'fixture_hidden_role_member'");
      try{
        const p=await tx.request().query("SELECT USER_NAME() AS principal,OBJECT_ID(N'dbo.TblEmpDayOff') AS objectId");
        expect(p.recordset[0].principal).toBe('fixture_hidden_role_member');
        if(p.recordset[0].objectId==null)await expect(readInstalledLegacyDayOffSchema(tx)).rejects.toThrow('SCHEDULE_SCHEMA_UNPROVEN');
        else {const state=await readInstalledLegacyDayOffSchema(tx).catch(()=>null);expect(state).not.toBe('absent');}
      }finally{await tx.request().batch('REVERT');}
    });
  });

  it('retains the exact composite employee-slot identity when a staff move changes employee at the same time', async()=>{
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval,txAtomicRescheduleClaims}=await import('../claims/slotClaimOps');
    const startAt=new Date('2027-01-20T12:00:00Z'),endAt=new Date('2027-01-20T12:15:00Z');
    await inTransaction(async tx=>{
      const claims=bindBookingSlotClaimTx(tx);
      await txClaimBookingInterval(claims,{empId:901,branchId:1,bookingId:9001,startAt,endAt});
      await txAtomicRescheduleClaims(claims,{bookingId:9001,empId:902,branchId:3,newStartAt:startAt,newEndAt:endAt});
      const rows=await claims.listByBookingId(9001);
      expect(rows.length).toBe(3);
      expect(rows.every(r=>r.empId===902&&r.branchId===3)).toBe(true);
      await txAtomicRescheduleClaims(claims,{bookingId:9001,empId:902,branchId:3,newStartAt:startAt,newEndAt:endAt});
      expect((await claims.listByBookingId(9001)).map(r=>r.claimId).sort()).toEqual(rows.map(r=>r.claimId).sort());
    });
  });
  it('updates existing exact employee/time claims on a same-time cross-branch move without deleting or duplicating them',async()=>{
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval,txAtomicRescheduleClaims}=await import('../claims/slotClaimOps');
    const startAt=new Date('2027-01-20T13:00:00Z'),endAt=new Date('2027-01-20T13:15:00Z');
    await inTransaction(async tx=>{
      const claims=bindBookingSlotClaimTx(tx);
      const before=await txClaimBookingInterval(claims,{empId:903,branchId:1,bookingId:9002,startAt,endAt});
      await txAtomicRescheduleClaims(claims,{bookingId:9002,empId:903,branchId:3,newStartAt:startAt,newEndAt:endAt});
      const rows=await claims.listByBookingId(9002);
      expect(rows.every(r=>r.empId===903&&r.branchId===3)).toBe(true);
      expect(rows.map(r=>r.claimId).sort()).toEqual(before.claims.map(r=>r.claimId).sort());
    });
  });
  it('does not steal existing holder claims when employee, branch or exact interval differs',async()=>{
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimHoldInterval}=await import('../claims/slotClaimOps');
    const {enforceClaimOrConvertBookingInTx}=await import('../claims/slotClaimIntegration');
    const saved=process.env.BOOKING_V2_SLOT_CLAIMS_MODE;
    process.env.BOOKING_V2_SLOT_CLAIMS_MODE='enforce';
    try{
      const startAt=new Date('2027-01-20T14:00:00Z'),endAt=new Date('2027-01-20T14:15:00Z');
      for(const change of [{empId:905},{branchId:3},{endAt:new Date('2027-01-20T14:20:00Z')}]) await inTransaction(async tx=>{
        const claims=bindBookingSlotClaimTx(tx);
        const holdToken='fixture-claim-hold-'+randomUUID();
        await txClaimHoldInterval(claims,{empId:904,branchId:1,startAt,endAt,holdToken});
        await expect(enforceClaimOrConvertBookingInTx(claims,{empId:904,branchId:1,startAt,endAt,bookingId:9003,holdToken,...change})).rejects.toThrow();
        expect((await claims.listByHoldToken(holdToken)).length).toBe(3);
        expect((await claims.listByBookingId(9003)).length).toBe(0);
      });
    }finally{if(saved===undefined)delete process.env.BOOKING_V2_SLOT_CLAIMS_MODE;else process.env.BOOKING_V2_SLOT_CLAIMS_MODE=saved;}
  });

  it('concurrent target acquisition refuses a conflicting move and keeps committed old claims; exact retry succeeds after the competing booking releases',async()=>{
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval,txAtomicRescheduleClaims}=await import('../claims/slotClaimOps');
    const startAt=new Date('2027-01-20T15:00:00Z'),endAt=new Date('2027-01-20T15:15:00Z');
    const move={bookingId:9004,empId:906,branchId:3,newStartAt:startAt,newEndAt:endAt};
    const execute=async(p:mssql.ConnectionPool,fn:(tx:mssql.Transaction)=>Promise<unknown>)=>{
      const tx=new mssql.Transaction(p);await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
      try{const result=await fn(tx);await tx.commit();return {ok:true,result};}
      catch(err){try{await tx.rollback();}catch{}return {ok:false,err};}
    };
    try{
      expect((await execute(pool!,tx=>txClaimBookingInterval(bindBookingSlotClaimTx(tx),{empId:907,branchId:1,bookingId:9004,startAt,endAt}))).ok).toBe(true);
      const both=await Promise.all([
        execute(pool!,tx=>txAtomicRescheduleClaims(bindBookingSlotClaimTx(tx),move)),
        execute(competing!,tx=>txClaimBookingInterval(bindBookingSlotClaimTx(tx),{empId:906,branchId:1,bookingId:9005,startAt,endAt})),
      ]);
      expect(both.filter(x=>x.ok)).toHaveLength(1);
      const snapshot=await inTransaction(async tx=>{
        const claims=bindBookingSlotClaimTx(tx);
        return {old:await claims.listByBookingId(9004),competitor:await claims.listByBookingId(9005)};
      });
      expect(snapshot.old).toHaveLength(3);
      if(both[0].ok){
        expect(snapshot.old.every(r=>r.empId===906&&r.branchId===3)).toBe(true);
        expect(snapshot.competitor).toHaveLength(0);
      }else{
        expect(snapshot.old.every(r=>r.empId===907&&r.branchId===1)).toBe(true);
        expect(snapshot.competitor).toHaveLength(3);
        expect((await execute(competing!,tx=>bindBookingSlotClaimTx(tx).deleteByBookingId(9005))).ok).toBe(true);
      }
      expect((await execute(pool!,tx=>txAtomicRescheduleClaims(bindBookingSlotClaimTx(tx),move))).ok).toBe(true);
      await inTransaction(async tx=>{
        const rows=await bindBookingSlotClaimTx(tx).listByBookingId(9004);
        expect(rows).toHaveLength(3);expect(rows.every(r=>r.empId===906&&r.branchId===3)).toBe(true);
      });
    }finally{await pool!.request().query("DELETE dbo.TblBookingSlotClaim WHERE BookingID IN(9004,9005)");}
  });

  const strictHolder={tenantId:tenant,holderDigest:'a'.repeat(64)};
  const strictInterval={branchId:1,empId:9,businessDate:'2027-01-20',startAt:new Date('2027-01-20T17:01:00Z'),endAt:new Date('2027-01-20T17:13:00Z')};
  async function readyScopedTest(tx:mssql.Transaction){
    await tx.request().query("UPDATE dbo.TblBranch SET BranchCode=N'CAMP_CAESAR',IsActive=1 WHERE BranchID=3; UPDATE dbo.Location SET Status=N'active' WHERE LegacyBranchId=3;");
  }
  async function putScopedBooking(tx:mssql.Transaction,bookingId:number,interval=strictInterval,clientId=7){
    await tx.request().input('id',mssql.Int,bookingId).input('code',mssql.NVarChar(32),'BK-FIXTURE-'+bookingId)
      .input('emp',mssql.Int,interval.empId).input('br',mssql.Int,interval.branchId).input('client',mssql.Int,clientId)
      .input('start',mssql.DateTime2,interval.startAt).input('end',mssql.DateTime2,interval.endAt)
      .query("INSERT dbo.Bookings(BookingID,BookingCode,ClientID,BranchID,AssignedEmpID,Status,AbsoluteStartUtc,AbsoluteEndUtc) VALUES(@id,@code,@client,@br,@emp,N'confirmed',@start,@end)");
  }
  it('strict scoped hold create and release are tied to one server-issued token, trusted holder, exact interval and canonical tenant',async()=>{
    const api=await import('../claims/strictScopedClaimHold');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      const h=await api.createStrictScopedClaimHoldInTx(tx,strictHolder,strictInterval);
      expect(h.holdToken).toMatch(/^t:[0-9a-f-]{36}:sc1_[0-9a-f]{32}$/);expect(h.holdToken.length).toBeLessThanOrEqual(80);
      const claims=bindBookingSlotClaimTx(tx);
      const n=(await claims.listByHoldToken(h.holdToken)).length;expect(n).toBe(3);
      const req={...strictInterval,holdToken:h.holdToken};
      await expect(api.releaseStrictScopedClaimHoldInTx(tx,{...strictHolder,holderDigest:'b'.repeat(64)},req)).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      await expect(api.releaseStrictScopedClaimHoldInTx(tx,strictHolder,{...req,startAt:new Date('2027-01-20T17:02:00Z')})).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      expect((await claims.listByHoldToken(h.holdToken)).length).toBe(n);
      expect(await api.releaseStrictScopedClaimHoldByTokenInTx(tx,strictHolder,h.holdToken)).toBe('released');
      expect(await api.releaseStrictScopedClaimHoldInTx(tx,strictHolder,req)).toBe('replay');
      expect((await claims.listByHoldToken(h.holdToken)).length).toBe(0);
    });
  });
  it('strict consume verifies exact canonical booking and holder, consumes once, refuses release after conversion, and preserves committed state on mismatch',async()=>{
    const api=await import('../claims/strictScopedClaimHold');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      const h=await api.createStrictScopedClaimHoldInTx(tx,strictHolder,strictInterval);
      const req={...strictInterval,holdToken:h.holdToken,bookingId:9006,expectedClientId:7};
      const claims=bindBookingSlotClaimTx(tx);
      await putScopedBooking(tx,9006,{...strictInterval,endAt:new Date('2027-01-20T17:12:00Z')});
      await expect(api.consumeStrictScopedClaimHoldInTx(tx,strictHolder,req)).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      expect((await claims.listByHoldToken(h.holdToken)).length).toBe(3);
      await tx.request().input('end',mssql.DateTime2,strictInterval.endAt).query('UPDATE dbo.Bookings SET AbsoluteEndUtc=@end WHERE BookingID=9006');
      expect(await api.consumeStrictScopedClaimHoldInTx(tx,strictHolder,req)).toBe('consumed');
      expect(await api.consumeStrictScopedClaimHoldInTx(tx,strictHolder,req)).toBe('replay');
      await expect(api.releaseStrictScopedClaimHoldInTx(tx,strictHolder,req)).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      expect((await claims.listByHoldToken(h.holdToken)).length).toBe(0);
      expect((await claims.listByBookingId(9006)).length).toBe(3);
    });
  });
  it('strict scoped hold refuses foreign, noncanonical, unapproved holder and ambiguous mapping before writing',async()=>{
    const api=await import('../claims/strictScopedClaimHold');
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      await expect(api.createStrictScopedClaimHoldInTx(tx,{...strictHolder,tenantId:foreign},strictInterval)).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      await expect(api.createStrictScopedClaimHoldInTx(tx,strictHolder,{...strictInterval,branchId:2})).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      await expect(api.createStrictScopedClaimHoldInTx(tx,{...strictHolder,holderDigest:'raw caller session'},strictInterval)).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      await tx.request().query("INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('"+tenant+"',1,N'active')");
      await expect(api.createStrictScopedClaimHoldInTx(tx,strictHolder,strictInterval)).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      const n=await tx.request().query("SELECT COUNT(*) AS n FROM dbo.TblBookingHold WHERE HoldKey LIKE N'%:sc1[_]%'");
      expect(n.recordset[0].n).toBe(0);
    });
  });

  it('competing strict consume/release serializes one outcome and a rolled-back consume preserves the original live hold',async()=>{
    const api=await import('../claims/strictScopedClaimHold');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const interval={...strictInterval,startAt:new Date('2027-01-20T18:01:00Z'),endAt:new Date('2027-01-20T18:13:00Z')};
    const run=async(p:mssql.ConnectionPool,fn:(tx:mssql.Transaction)=>Promise<unknown>)=>{
      const tx=new mssql.Transaction(p);await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
      try{const result=await fn(tx);await tx.commit();return {ok:true,result};}
      catch(err){try{await tx.rollback();}catch{}return {ok:false,err};}
    };
    let token='';
    try{
      const setup=await run(pool!,async tx=>{
        await readyScopedTest(tx);const h=await api.createStrictScopedClaimHoldInTx(tx,strictHolder,interval);
        await putScopedBooking(tx,9007,interval);return h;
      });
      expect(setup.ok).toBe(true);token=(setup.result as {holdToken:string}).holdToken;
      const req={...interval,holdToken:token,bookingId:9007,expectedClientId:7};
      expect((await run(pool!,async tx=>{await api.consumeStrictScopedClaimHoldInTx(tx,strictHolder,req);throw Error('fixture injected rollback');})).ok).toBe(false);
      await inTransaction(async tx=>{
        const claims=bindBookingSlotClaimTx(tx);
        expect((await claims.listByHoldToken(token)).length).toBe(3);
        expect((await claims.listByBookingId(9007)).length).toBe(0);
      });
      const both=await Promise.all([
        run(pool!,tx=>api.consumeStrictScopedClaimHoldInTx(tx,strictHolder,req)),
        run(competing!,tx=>api.releaseStrictScopedClaimHoldInTx(tx,strictHolder,req)),
      ]);
      expect(both.filter(x=>x.ok)).toHaveLength(1);
      await inTransaction(async tx=>{
        const claims=bindBookingSlotClaimTx(tx);
        expect((await claims.listByHoldToken(token)).length).toBe(0);
        expect((await claims.listByBookingId(9007)).length).toBe(both[0].ok?3:0);
        const state=await tx.request().input('token',mssql.NVarChar(200),token).query('SELECT Status FROM dbo.TblBookingHold WHERE HoldKey=@token');
        expect(state.recordset[0].Status).toBe(both[0].ok?'consumed':'released');
      });
    }finally{
      await pool!.request().input('token',mssql.NVarChar(200),token).query("DELETE dbo.TblBookingSlotClaim WHERE BookingID=9007 OR HoldToken=@token; DELETE dbo.TblBookingHold WHERE HoldKey=@token; DELETE dbo.Bookings WHERE BookingID=9007; UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3; UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3;");
    }
  });

  it('scoped enforcement decision keeps global OFF and unrelated tenant untouched, proves exact canonical pair and denies cross-scope CUT location/employee',async()=>{
    const api=await import('../claims/cutScopedClaimsPolicy');
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce',BOOKING_V2_SLOT_CLAIMS_MODE:'off'};
    expect(api.cutScopedClaimsRequested(tenant,env)).toBe(true);
    expect(api.cutScopedClaimsRequested(foreign,env)).toBe(false);
    expect(api.cutScopedClaimsRequested(tenant,{...env,CUT_SCOPED_SLOT_CLAIMS_MODE:'off'})).toBe(false);
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      expect(await api.resolveCutScopedClaimModeInTx(tx,{tenantId:tenant,branchId:1,empId:9},env)).toBe('cut_enforce');
      expect(await api.resolveCutScopedClaimModeInTx(tx,{tenantId:foreign,branchId:2,empId:999},env)).toBe('legacy');
      await expect(api.resolveCutScopedClaimModeInTx(tx,{tenantId:tenant,branchId:2,empId:9},env)).rejects.toThrow('SCOPED_CLAIMS_UNPROVEN');
      await expect(api.resolveCutScopedClaimModeInTx(tx,{tenantId:tenant,branchId:1,empId:999},env)).rejects.toThrow('SCOPED_CLAIMS_UNPROVEN');
      await tx.request().query("INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('"+tenant+"',1,N'active')");
      await expect(api.resolveCutScopedClaimModeInTx(tx,{tenantId:tenant,branchId:1,empId:9},env)).rejects.toThrow('SCOPED_CLAIMS_UNPROVEN');
    });
  });

  it('server hold capabilities have canonical cryptographic entropy and exact digest, never accept malformed input',async()=>{
    const api=await import('../claims/cutScopedClaimsPolicy');
    const a=api.mintScopedHolderCapability(),b=api.mintScopedHolderCapability();
    expect(a.proof).not.toBe(b.proof);expect(a.proof).toHaveLength(43);expect(a.holderDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(api.scopedHolderDigest(a.proof)).toBe(a.holderDigest);
    expect(api.scopedHolderDigest(b.proof)).not.toBe(a.holderDigest);
    expect(()=>api.scopedHolderDigest('a'.repeat(42))).toThrow('SCOPED_CLAIMS_UNPROVEN');
  });

  it('signed member route moves and replays inside exact CUT scope with global claims OFF; mode-off still refuses',async()=>{
    const oldScope=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE,oldGlobal=process.env.BOOKING_V2_SLOT_CLAIMS_MODE,oldEnabled=process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED;
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    let input:Awaited<ReturnType<typeof prepareCanonicalMove>>;
    try{await readyScopedTest(seed);input=await prepareCanonicalMove(seed);await seed.commit();}catch(err){await seed.rollback();throw err;}
    const bff='fixture-only-member-booking-bff-key-123456789012345';
    const request=(body:unknown,auth=bff)=>rescheduleRoute(new NextRequest('https://fixture.example/api/public/cut-club/booking/reschedule',{method:'POST',headers:{authorization:'Bearer '+auth,'x-cut-club-session':liveToken,'content-type':'application/json'},body:JSON.stringify(body)}));
    const preview={action:'preview',code,workDate:input.approvedOffer.workDate,time:'15:00',dayOffset:0};
    process.env.CUT_CLUB_BFF_SHARED_KEY=bff;process.env.SESSION_SECRET='fixture-only-explicit-signing-secret-00000';
    process.env.BOOKING_V2_SLOT_CLAIMS_MODE='off';process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='off';process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='true';
    allowFixturePool=true;
    try{
      expect((await request(preview)).status).toBe(503);
      process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
      expect((await request(preview,'bad-key')).status).toBe(401);
      const p=await request(preview);expect(p.status).toBe(200);const body=await p.json();
      expect(body).toMatchObject({ok:true,preview:{code,time:'15:00',durationMinutes:30}});
      const confirm={action:'confirm',code,offerToken:body.preview.offerToken,requestId:randomUUID()};
      const result=await request(confirm);expect(result.status).toBe(200);expect(await result.json()).toMatchObject({reschedule:{idempotentReplay:false}});
      const replay=await request(confirm);expect(replay.status).toBe(200);expect(await replay.json()).toMatchObject({reschedule:{idempotentReplay:true}});
      const rows=await pool!.request().query('SELECT EmpID,BranchID,AbsoluteSlotStartUtc FROM dbo.TblBookingSlotClaim WHERE BookingID=100 ORDER BY AbsoluteSlotStartUtc');
      expect(rows.recordset.map(r=>new Date(r.AbsoluteSlotStartUtc).getTime())).toEqual(absoluteSlotStartsForInterval({startAt:input.approvedOffer.startMs,endAt:input.approvedOffer.endMs}));
      expect(rows.recordset.every(r=>r.EmpID===9&&r.BranchID===1)).toBe(true);expect(process.env.BOOKING_V2_SLOT_CLAIMS_MODE).toBe('off');
    }finally{
      allowFixturePool=false;
      for(const [name,value] of [['CUT_SCOPED_SLOT_CLAIMS_MODE',oldScope],['BOOKING_V2_SLOT_CLAIMS_MODE',oldGlobal],['CUT_CLUB_MEMBER_RESCHEDULE_ENABLED',oldEnabled]] as const){if(value===undefined)delete process.env[name];else process.env[name]=value;}
      await pool!.request().query("UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3;");
    }
  },30000);

  it('hard production latch keeps scoped enforcement OFF even with operator flag; isolated fixture can exercise it',async()=>{
    const api=await import('../claims/cutScopedClaimsPolicy');
    const env:NodeJS.ProcessEnv={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce'};
    const actual=await vi.importActual<typeof import('../claims/cutScopedClaimsReleaseGate')>('../claims/cutScopedClaimsReleaseGate');
    expect(actual.cutScopedClaimsReleaseReady()).toBe(false);
    scopedReleaseFixture.enabled=false;
    try{
      expect(api.cutScopedClaimsRequested(tenant,env)).toBe(false);
      expect(api.scopedHoldTokenReserved('t:'+tenant+':sc1_'+'a'.repeat(32))).toBe(false);
      const strict=await import('../claims/strictScopedClaimHold');
      const request=vi.fn(()=>{throw Error('DB request must not occur while hard-OFF');});
      const tx={request} as unknown as mssql.Transaction;
      await expect(strict.createStrictScopedClaimHoldInTx(tx,strictHolder,strictInterval)).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      await expect(strict.releaseStrictScopedClaimHoldByTokenInTx(tx,strictHolder,'t:'+tenant+':sc1_'+'a'.repeat(32))).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      expect(request).not.toHaveBeenCalled();
    }finally{scopedReleaseFixture.enabled=true;}
    expect(api.cutScopedClaimsRequested(tenant,env)).toBe(true);
  });
  it('strict scoped queue creation rejects unknown duration, manual override and conflicting exact claim; real queue interval blocks strict hold',async()=>{
    const api=await import('../claims/cutScopedQueueOccupancy');
    const {createStrictScopedClaimHoldInTx}=await import('../claims/strictScopedClaimHold');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const interval={...strictInterval,startAt:new Date('2027-01-20T16:00:00Z'),endAt:new Date('2027-01-20T16:15:00Z')};
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce',BOOKING_V2_SLOT_CLAIMS_MODE:'off'};
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      const input={...interval,tenantId:tenant,durationMinutes:15,force:false};
      await expect(api.assertScopedQueueCreateInTx(tx,{...input,durationMinutes:null},env)).rejects.toThrow('SCOPED_QUEUE_UNPROVEN');
      await expect(api.assertScopedQueueCreateInTx(tx,{...input,force:true},env)).rejects.toThrow('SCOPED_QUEUE_UNPROVEN');
      const claims=bindBookingSlotClaimTx(tx);
      await txClaimBookingInterval(claims,{empId:9,branchId:1,bookingId:9010,startAt:interval.startAt,endAt:interval.endAt});
      await expect(api.assertScopedQueueCreateInTx(tx,input,env)).rejects.toThrow();
      await claims.deleteByBookingId(9010);
      expect(await api.assertScopedQueueCreateInTx(tx,input,env)).toBe('cut_enforce');
      await tx.request().input('day',mssql.Date,interval.businessDate).input('start',mssql.DateTime2,interval.startAt).query(
        "INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime,DurationMinutes,BranchID) VALUES(9010,N'Q-FIX',1,N'waiting',9,@start,@day,SYSUTCDATETIME(),15,1)");
      await api.assertPersistedScopedQueueInTx(tx,input,9010);
      await expect(createStrictScopedClaimHoldInTx(tx,strictHolder,interval)).rejects.toThrow();
    });
  });

  it('real concurrent scoped queue and hold writers share employee lock and exactly one persists',async()=>{
    const api=await import('../claims/cutScopedQueueOccupancy');
    const {createStrictScopedClaimHoldInTx}=await import('../claims/strictScopedClaimHold');
    const interval={...strictInterval,startAt:new Date('2027-01-20T16:30:00Z'),endAt:new Date('2027-01-20T16:45:00Z')};
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce',BOOKING_V2_SLOT_CLAIMS_MODE:'off'};
    const run=async(p:mssql.ConnectionPool,fn:(tx:mssql.Transaction)=>Promise<unknown>)=>{
      const tx=new mssql.Transaction(p);await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
      try{const result=await fn(tx);await tx.commit();return {ok:true,result};}
      catch(err){try{await tx.rollback();}catch{}return {ok:false,err};}
    };
    let token='';
    try{
      expect((await run(pool!,readyScopedTest)).ok).toBe(true);
      const input={...interval,tenantId:tenant,durationMinutes:15};
      const both=await Promise.all([
        run(pool!,async tx=>{
          expect(await api.assertScopedQueueCreateInTx(tx,input,env)).toBe('cut_enforce');
          await tx.request().input('day',mssql.Date,interval.businessDate).input('start',mssql.DateTime2,interval.startAt).query(
            "INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime,DurationMinutes,BranchID) VALUES(9011,N'Q-FIX2',1,N'waiting',9,@start,@day,SYSUTCDATETIME(),15,1)");
          await api.assertPersistedScopedQueueInTx(tx,input,9011);
        }),
        run(competing!,tx=>createStrictScopedClaimHoldInTx(tx,strictHolder,interval)),
      ]);
      if(both[1].ok)token=(both[1].result as {holdToken:string}).holdToken;
      expect(both.filter(x=>x.ok)).toHaveLength(1);
      const rows=await pool!.request().input('token',mssql.NVarChar(200),token).query("SELECT COUNT(*) n FROM dbo.QueueTickets WHERE QueueTicketID=9011;SELECT COUNT(*) n FROM dbo.TblBookingHold WHERE HoldKey=@token");
      const sets=rows.recordsets as Array<Array<{n:number}>>;expect(sets[0][0].n+sets[1][0].n).toBe(1);
    }finally{await pool!.request().input('token',mssql.NVarChar(200),token).query("DELETE dbo.TblBookingSlotClaim WHERE HoldToken=@token;DELETE dbo.TblBookingHold WHERE HoldKey=@token;DELETE dbo.QueueTickets WHERE QueueTicketID=9011;UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3;");}
  });

  it('existing global OFF and shadow do not execute enforce conversion; global enforce exact valid hold still converts with hard scoped latch OFF',async()=>{
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimHoldInterval}=await import('../claims/slotClaimOps');
    const {enforceClaimOrConvertBookingInTx}=await import('../claims/slotClaimIntegration');
    const old=process.env.BOOKING_V2_SLOT_CLAIMS_MODE;scopedReleaseFixture.enabled=false;
    try{await inTransaction(async tx=>{
      const claims=bindBookingSlotClaimTx(tx),startAt=new Date('2027-01-20T15:00:00Z'),endAt=new Date('2027-01-20T15:15:00Z'),holdToken='legacy-fixture-'+randomUUID();
      await txClaimHoldInterval(claims,{empId:915,branchId:1,startAt,endAt,holdToken});
      const args={empId:915,branchId:1,startAt,endAt,bookingId:9015,holdToken};
      for(const mode of ['off','shadow']){process.env.BOOKING_V2_SLOT_CLAIMS_MODE=mode;await enforceClaimOrConvertBookingInTx(claims,args);expect((await claims.listByHoldToken(holdToken)).length).toBe(3);}
      process.env.BOOKING_V2_SLOT_CLAIMS_MODE='enforce';await enforceClaimOrConvertBookingInTx(claims,args);
      expect((await claims.listByHoldToken(holdToken)).length).toBe(0);expect((await claims.listByBookingId(9015)).length).toBe(3);
    });}finally{scopedReleaseFixture.enabled=true;if(old===undefined)delete process.env.BOOKING_V2_SLOT_CLAIMS_MODE;else process.env.BOOKING_V2_SLOT_CLAIMS_MODE=old;}
  });

  it('expired scoped hold terminalizes and removes exact remaining expired rows; wrong holder or live hold never touched',async()=>{
    const api=await import('../claims/strictScopedClaimHold');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      const h=await api.createStrictScopedClaimHoldInTx(tx,strictHolder,strictInterval);
      await expect(api.expireStrictScopedClaimHoldInTx(tx,h.holdToken)).rejects.toThrow('HOLD_SCOPE_UNPROVEN');
      const claims=bindBookingSlotClaimTx(tx);expect((await claims.listByHoldToken(h.holdToken)).length).toBe(3);
      const expired=new Date(Date.now()-1000);
      await tx.request().input('hold',mssql.NVarChar(200),h.holdToken).input('exp',mssql.DateTime2,expired)
        .query("UPDATE dbo.TblBookingHold SET ExpiresAt=@exp WHERE HoldKey=@hold;UPDATE dbo.TblBookingSlotClaim SET ExpiresAtUtc=@exp WHERE HoldToken=@hold;");
      expect(await api.expireStrictScopedClaimHoldInTx(tx,h.holdToken)).toBe('expired');
      expect(await api.expireStrictScopedClaimHoldInTx(tx,h.holdToken)).toBe('replay');
      expect((await claims.listByHoldToken(h.holdToken)).length).toBe(0);
    });
  });
  it('scoped invoice conversion releases exact booking claims only after actual same-branch/client invoice link, all in caller transaction',async()=>{
    const {markBookingConverted}=await import('@/apps/booking/internal/bookingRepository');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    try{await inTransaction(async tx=>{
      await readyScopedTest(tx);
      await putScopedBooking(tx,9020);
      const claims=bindBookingSlotClaimTx(tx);
      await txClaimBookingInterval(claims,{empId:9,branchId:1,bookingId:9020,startAt:strictInterval.startAt,endAt:strictInterval.endAt});
      const input={bookingId:9020,legacyInvId:9020,legacyInvType:'service'};
      await expect(markBookingConverted(tx,input)).rejects.toThrow('SCOPED_CLAIMS_UNPROVEN');
      expect((await claims.listByBookingId(9020)).length).toBe(3);
      await tx.request().query("INSERT dbo.TblinvServHead(BranchID,ClientID,invDate,invType,invID) VALUES(1,7,'2027-01-20',N'service',9020)");
      await markBookingConverted(tx,input);
      expect((await claims.listByBookingId(9020)).length).toBe(0);
      const row=await tx.request().query('SELECT Status,ConvertedInvID,ConvertedInvType FROM dbo.Bookings WHERE BookingID=9020');
      expect(row.recordset[0]).toMatchObject({Status:'completed',ConvertedInvID:9020,ConvertedInvType:'service'});
    });}finally{if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;}
  });

  it('new scoped hold terminalizes older expired hold for same employee, including lazily purged claim rows, without touching another employee',async()=>{
    const api=await import('../claims/strictScopedClaimHold');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      const first=await api.createStrictScopedClaimHoldInTx(tx,strictHolder,strictInterval);
      const expired=new Date(Date.now()-1000);
      await tx.request().input('hold',mssql.NVarChar(200),first.holdToken).input('exp',mssql.DateTime2,expired).query(
        "UPDATE dbo.TblBookingHold SET ExpiresAt=@exp WHERE HoldKey=@hold;UPDATE dbo.TblBookingSlotClaim SET ExpiresAtUtc=@exp WHERE HoldToken=@hold;DELETE FROM dbo.TblBookingSlotClaim WHERE HoldToken=@hold;");
      const next=await api.createStrictScopedClaimHoldInTx(tx,strictHolder,strictInterval);
      expect(next.holdToken).not.toBe(first.holdToken);
      const state=await tx.request().input('old',mssql.NVarChar(200),first.holdToken).query('SELECT Status FROM dbo.TblBookingHold WHERE HoldKey=@old');
      expect(state.recordset[0].Status).toBe('expired');
      expect((await bindBookingSlotClaimTx(tx).listByHoldToken(next.holdToken)).length).toBe(3);
    });
  });

  it('actual scoped employee add-on refuses an occupied claim extension and preserves old booking, then extends exact claim coverage on retry',async()=>{
    const {reserveAddon}=await import('@/lib/employee-portal/bookingAddonAvailability');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    let end:Date;
    try{
      await readyScopedTest(seed);await prepareCanonicalMove(seed);
      const row=await seed.request().query('SELECT AbsoluteEndUtc FROM dbo.Bookings WHERE BookingID=100');end=new Date(row.recordset[0].AbsoluteEndUtc);
      await txClaimBookingInterval(bindBookingSlotClaimTx(seed),{empId:9,branchId:1,bookingId:9021,startAt:end,endAt:new Date(end.getTime()+1800000)});
      await seed.commit();
    }catch(err){await seed.rollback();throw err;}
    allowFixturePool=true;
    try{
      const args={bookingId:100,empId:9,tenantId:tenant,proId:77,expectedEndAt:end.toISOString()};
      const conflict=await reserveAddon(args);expect(conflict.ok).toBe(false);
      const before=await pool!.request().query('SELECT AbsoluteEndUtc FROM dbo.Bookings WHERE BookingID=100;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=100;SELECT COUNT(*) n FROM dbo.BookingServices WHERE BookingID=100;');
      let sets=before.recordsets as Array<Array<Record<string,unknown>>>;expect(new Date(String(sets[0][0].AbsoluteEndUtc)).getTime()).toBe(end.getTime());expect(sets[1][0].n).toBe(6);expect(sets[2][0].n).toBe(1);
      await pool!.request().query('DELETE dbo.TblBookingSlotClaim WHERE BookingID=9021');
      const success=await reserveAddon(args);expect(success.ok).toBe(true);
      const after=await pool!.request().query('SELECT AbsoluteEndUtc FROM dbo.Bookings WHERE BookingID=100;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=100;SELECT COUNT(*) n FROM dbo.BookingServices WHERE BookingID=100;');
      sets=after.recordsets as Array<Array<Record<string,unknown>>>;expect(new Date(String(sets[0][0].AbsoluteEndUtc)).getTime()).toBe(end.getTime()+1800000);expect(sets[1][0].n).toBe(12);expect(sets[2][0].n).toBe(2);
    }finally{
      allowFixturePool=false;await pool!.request().query("DELETE dbo.TblBookingSlotClaim WHERE BookingID=9021;UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
    }
  },30000);

  it('actual scoped queue cancel verifies branch and releases linked booking claims atomically, never frees in-service ticket',async()=>{
    const {cancelQueueTicketCore}=await import('@/lib/queueCancelCore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      await readyScopedTest(seed);await putScopedBooking(seed,9030,strictInterval);
      await txClaimBookingInterval(bindBookingSlotClaimTx(seed),{empId:9,branchId:1,bookingId:9030,startAt:strictInterval.startAt,endAt:strictInterval.endAt});
      await seed.request().input('day',mssql.Date,strictInterval.businessDate).input('start',mssql.DateTime2,strictInterval.startAt).query(
        "INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime,DurationMinutes,BranchID,BookingID,ClientID) VALUES(9030,N'FIX-CANCEL',2,N'waiting',9,@start,@day,SYSUTCDATETIME(),12,1,9030,7),(9031,N'FIX-ACTIVE',3,N'in_service',9,@start,@day,SYSUTCDATETIME(),12,1,NULL,7)");
      await seed.commit();
    }catch(err){await seed.rollback();throw err;}
    allowFixturePool=true;
    try{
      await expect(cancelQueueTicketCore({ticketId:9030,sessionBranchId:3,cancelBooking:true})).rejects.toThrow();
      await expect(cancelQueueTicketCore({ticketId:9031,sessionBranchId:1,cancelBooking:false})).rejects.toThrow();
      const result=await cancelQueueTicketCore({ticketId:9030,sessionBranchId:1,cancelBooking:true});expect(result.bookingCancelled).toBe(true);
      const check=await pool!.request().query("SELECT Status FROM dbo.QueueTickets WHERE QueueTicketID=9030;SELECT Status FROM dbo.Bookings WHERE BookingID=9030;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9030;SELECT Status FROM dbo.QueueTickets WHERE QueueTicketID=9031");
      const sets=check.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0].Status).toBe('cancelled');expect(sets[1][0].Status).toBe('cancelled');expect(sets[2][0].n).toBe(0);expect(sets[3][0].Status).toBe('in_service');
    }finally{
      allowFixturePool=false;await pool!.request().query("DELETE dbo.TblBookingSlotClaim WHERE BookingID=9030;DELETE dbo.QueueTickets WHERE QueueTicketID IN(9030,9031);DELETE dbo.Bookings WHERE BookingID=9030;UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
    }
  },30000);

  it('scoped queue transfer proves destination actual claims, writes history once, and refuses linked transfer or active-service cancellation',async()=>{
    const {mutateScopedQueueInTx}=await import('@/lib/booking/claims/scopedQueueLifecycle');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const day=shiftBusinessDate(getCairoBusinessDate(),1);
    const start=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'19:00',calendarDayOffset:0}));
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce'};
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      await tx.request().query("INSERT dbo.TblEmp VALUES(19,'"+tenant+"',N'Fixture',N'Barber',1,N'full_time',0,'09:00','23:00');INSERT dbo.TblEmpBranchAssignment VALUES(19,1,1,1,'2020-01-01',NULL);INSERT dbo.TblEmpBranchWorkSchedule(EmpID,BranchID,DayOfWeek,IsWorking,StartTime,EndTime,IsActive,EffectiveFrom) SELECT 19,1,d,1,'09:00','23:00',1,'2020-01-01' FROM(VALUES(0),(1),(2),(3),(4),(5),(6))v(d);");
      await tx.request().input('day',mssql.Date,day).input('start',mssql.DateTime2,start).query(
        "INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime,DurationMinutes,BranchID,BookingID,ClientID) VALUES(9032,N'FIX-TRANSFER',4,N'waiting',9,@start,@day,SYSUTCDATETIME(),15,1,NULL,7),(9033,N'FIX-LINK',5,N'waiting',9,@start,@day,SYSUTCDATETIME(),15,1,100,7),(9034,N'FIX-SERVICE',6,N'in_service',9,@start,@day,SYSUTCDATETIME(),15,1,NULL,7)");
      const claims=bindBookingSlotClaimTx(tx);await txClaimBookingInterval(claims,{empId:19,branchId:1,bookingId:9032,startAt:start,endAt:new Date(start.getTime()+900000)});
      const args={ticketId:9032,branchId:1,tenantId:tenant,userId:1,action:'transfer',transferEmpId:19};
      await expect(mutateScopedQueueInTx(tx,args,env)).rejects.toThrow();
      await claims.deleteByBookingId(9032);
      expect(await mutateScopedQueueInTx(tx,args,env)).toMatchObject({handled:true,newStatus:'waiting'});
      const proof=await tx.request().query("SELECT EmpID FROM dbo.QueueTickets WHERE QueueTicketID=9032;SELECT COUNT(*) n FROM dbo.QueueTicketHistory WHERE QueueTicketID=9032");
      const sets=proof.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0].EmpID).toBe(19);expect(sets[1][0].n).toBe(1);
      await expect(mutateScopedQueueInTx(tx,{...args,ticketId:9033},env)).rejects.toThrow();
      await expect(mutateScopedQueueInTx(tx,{...args,ticketId:9034,action:'cancelled'},env)).rejects.toThrow();
    });
  });

  it('scoped linked queue service start retains claims and done proves actual start before terminal booking claim release',async()=>{
    const {mutateScopedQueueInTx}=await import('@/lib/booking/claims/scopedQueueLifecycle');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce'};
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      // Derive a future-ish live interval from SQL's real UTC instant; fixture expands today's
      // canonical schedule as needed without overriding any production policy.
      const now=(await tx.request().query('SELECT SYSUTCDATETIME() n')).recordset[0].n as Date;
      const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',hourCycle:'h23'}).format(now));
      const from=hour<4?'23:00':hour>=22?'21:00':'00:00',to=hour<4?'06:00':hour>=22?'03:00':'23:59';
      await tx.request().input('from',mssql.VarChar(5),from).input('to',mssql.VarChar(5),to)
        .query('UPDATE dbo.TblEmpBranchWorkSchedule SET StartTime=@from,EndTime=@to WHERE EmpID=9 AND BranchID=1');
      const date=getCairoBusinessDate(now),start=new Date(Math.ceil(now.getTime()/300000)*300000);
      const end=new Date(start.getTime()+15*60000);
      const interval={...strictInterval,businessDate:date,startAt:start,endAt:end};
      await putScopedBooking(tx,9035,interval);
      const claims=bindBookingSlotClaimTx(tx);await txClaimBookingInterval(claims,{empId:9,branchId:1,bookingId:9035,startAt:start,endAt:end});
      await tx.request().input('day',mssql.Date,date).input('start',mssql.DateTime2,start).query(
        "INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime,DurationMinutes,BranchID,BookingID,ClientID) VALUES(9035,N'FIX-START',7,N'waiting',9,@start,@day,SYSUTCDATETIME(),15,1,9035,7)");
      const args={ticketId:9035,branchId:1,tenantId:tenant,userId:1,action:'in_service'};
      expect(await mutateScopedQueueInTx(tx,args,env)).toMatchObject({handled:true,newStatus:'in_service'});
      expect((await claims.listByBookingId(9035)).length).toBe(3);
      expect(await mutateScopedQueueInTx(tx,{...args,action:'done'},env)).toMatchObject({handled:true,newStatus:'done'});
      expect(await mutateScopedQueueInTx(tx,{...args,action:'done'},env)).toMatchObject({handled:true,newStatus:'done'});
      const proof=await tx.request().query("SELECT Status,ServiceStartedAt,ServiceEndedAt FROM dbo.QueueTickets WHERE QueueTicketID=9035;SELECT Status FROM dbo.Bookings WHERE BookingID=9035;SELECT COUNT(*) n FROM dbo.QueueTicketHistory WHERE QueueTicketID=9035");
      const sets=proof.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0].Status).toBe('done');expect(sets[0][0].ServiceStartedAt).toBeTruthy();expect(sets[0][0].ServiceEndedAt).toBeTruthy();expect(sets[1][0].Status).toBe('completed');expect(sets[2][0].n).toBe(2);expect((await claims.listByBookingId(9035)).length).toBe(0);
    });
  });

  it('scoped cross-employee add-on assignment refuses an orphan target claim and keeps source claims unchanged',async()=>{
    const {assignAddonTransfer}=await import('@/lib/booking/addonTransfer');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    let start:Date;
    try{
      await readyScopedTest(seed);
      const day=shiftBusinessDate(getCairoBusinessDate(),1);
      start=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'20:30',calendarDayOffset:0}));
      const begin=new Date(start.getTime()-1800000);
      await putScopedBooking(seed,9040,{...strictInterval,businessDate:day,startAt:begin,endAt:start});
      await seed.request().input('day',mssql.Date,day).query("UPDATE dbo.Bookings SET BookingDate=@day,PublicWorkDate=@day,PublicDayOffset=0,StartTime='20:00',EndTime='20:30',Source=N'website' WHERE BookingID=9040;INSERT dbo.BookingServices(BookingID,ProID,EmpID,Qty,Price,DurationMinutes) VALUES(9040,77,9,1,200,30)");
      await txClaimBookingInterval(bindBookingSlotClaimTx(seed),{empId:9,branchId:1,bookingId:9040,startAt:begin,endAt:start});
      await seed.request().query("INSERT dbo.TblEmp VALUES(29,'"+tenant+"',N'Fixture',N'Barber',1,N'full_time',0,'09:00','23:00');INSERT dbo.TblEmpBranchAssignment VALUES(29,1,1,1,'2020-01-01',NULL);INSERT dbo.TblEmpBranchWorkSchedule(EmpID,BranchID,DayOfWeek,IsWorking,StartTime,EndTime,IsActive,EffectiveFrom) SELECT 29,1,d,1,'09:00','23:00',1,'2020-01-01' FROM(VALUES(0),(1),(2),(3),(4),(5),(6))v(d);INSERT dbo.TblBookingAddonTransferRequest(BookingID,RequestID,TenantId,BranchID,OriginalEmpID,ProID,Status) VALUES(9040,9040,'"+tenant+"',1,9,77,N'pending');");
      await txClaimBookingInterval(bindBookingSlotClaimTx(seed),{empId:29,branchId:1,bookingId:9041,startAt:start,endAt:new Date(start.getTime()+1800000)});
      await seed.commit();
    }catch(err){await seed.rollback();throw err;}
    allowFixturePool=true;
    try{
      // Actual service entry point; an orphan BOOKING claim has no legacy booking row.
      const args={requestId:9040,assignedEmpId:29,proposedStartAt:start.toISOString(),tenantId:tenant,branchId:1};
      await expect(assignAddonTransfer(args)).rejects.toThrow('SCOPED_ADDON_TRANSFER_UNPROVEN');
      const before=await pool!.request().query('SELECT Status FROM dbo.TblBookingAddonTransferRequest WHERE RequestID=9040;SELECT COUNT(*) n FROM dbo.BookingServices WHERE BookingID=9040;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9040');
      let sets=before.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0].Status).toBe('pending');expect(sets[1][0].n).toBe(1);expect(sets[2][0].n).toBe(6);
      await pool!.request().query('DELETE dbo.TblBookingSlotClaim WHERE BookingID=9041');
      const success=await assignAddonTransfer(args);expect(success.assignedEmpId).toBe(29);
      const after=await pool!.request().query('SELECT Status,AssignedEmpID,StartAtUtc,EndAtUtc FROM dbo.TblBookingAddonTransferRequest WHERE RequestID=9040;SELECT COUNT(*) n FROM dbo.BookingServices WHERE BookingID=9040;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9040');
      sets=after.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0]).toMatchObject({Status:'assigned',AssignedEmpID:29});expect(new Date(String(sets[0][0].StartAtUtc)).getTime()).toBe(start.getTime());expect(new Date(String(sets[0][0].EndAtUtc)).getTime()).toBe(start.getTime()+1800000);expect(sets[1][0].n).toBe(2);expect(sets[2][0].n).toBe(6);
    }finally{
      allowFixturePool=false;await pool!.request().query("DELETE dbo.TblBookingSlotClaim WHERE BookingID=9041;DELETE dbo.TblBookingAddonTransferRequest WHERE RequestID=9040;DELETE dbo.BookingServices WHERE BookingID=9040;DELETE dbo.TblBookingSlotClaim WHERE BookingID=9040;DELETE dbo.Bookings WHERE BookingID=9040;DELETE dbo.TblEmpBranchWorkSchedule WHERE EmpID=29;DELETE dbo.TblEmpBranchAssignment WHERE EmpID=29;DELETE dbo.TblEmp WHERE EmpID=29;UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
    }
  },30000);

  it('scoped restore acquires fresh exact claims before restoring a cancelled booking, never overwrites a competing claim',async()=>{
    const {restoreScopedBookingInTx}=await import('../claims/scopedBookingRestore');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce'};
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      const day=shiftBusinessDate(getCairoBusinessDate(),2),start=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'15:00',calendarDayOffset:0})),end=new Date(start.getTime()+1800000);
      await putScopedBooking(tx,9042,{...strictInterval,businessDate:day,startAt:start,endAt:end});
      await tx.request().input('day',mssql.Date,day).query("UPDATE dbo.Bookings SET Status=N'cancelled',BookingDate=@day,PublicWorkDate=@day,PublicDayOffset=0,StartTime='15:00',EndTime='15:30',Source=N'website',CancelledAt=SYSUTCDATETIME() WHERE BookingID=9042;INSERT dbo.BookingServices(BookingID,ProID,EmpID,Qty,Price,DurationMinutes) VALUES(9042,77,9,1,200,30)");
      const claims=bindBookingSlotClaimTx(tx);
      await txClaimBookingInterval(claims,{empId:9,branchId:1,bookingId:9043,startAt:start,endAt:end});
      const args={bookingId:9042,tenantId:tenant,branchId:1};
      await expect(restoreScopedBookingInTx(tx,args,env)).rejects.toThrow();
      const before=await tx.request().query("SELECT Status FROM dbo.Bookings WHERE BookingID=9042");expect(before.recordset[0].Status).toBe('cancelled');expect((await claims.listByBookingId(9042)).length).toBe(0);
      await claims.deleteByBookingId(9043);
      await expect(restoreScopedBookingInTx(tx,{...args,tenantId:foreign},env)).rejects.toThrow();
      expect(await restoreScopedBookingInTx(tx,args,env)).toMatchObject({handled:true,restored:true});
      expect((await claims.listByBookingId(9042)).length).toBe(6);
      const after=await tx.request().query("SELECT Status,CancelledAt FROM dbo.Bookings WHERE BookingID=9042");expect(after.recordset[0]).toMatchObject({Status:'confirmed',CancelledAt:null});
      expect(await restoreScopedBookingInTx(tx,args,env)).toMatchObject({handled:true,restored:false});
      expect((await claims.listByBookingId(9042)).length).toBe(6);
    });
  });

  it('scoped booking arrival creates one exact-duration linked queue and service audit while retaining original booking claims',async()=>{
    const {arriveScopedBookingInTx}=await import('../claims/scopedBookingArrival');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce'};
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      const now=(await tx.request().query('SELECT SYSUTCDATETIME() n')).recordset[0].n as Date;
      const day=getCairoBusinessDate(now),start=new Date(Math.ceil((now.getTime()+15*60000)/300000)*300000),end=new Date(start.getTime()+1800000);
      const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',hourCycle:'h23'}).format(start));
      const hm=(d:Date)=>new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);
      const datePart=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(start);
      const dayOffset=datePart===day?0:1;
      const from=hour<4?'23:00':hour>=22?'21:00':'00:00',to=hour<4?'06:00':hour>=22?'04:00':'23:59';
      await tx.request().input('from',mssql.VarChar(5),from).input('to',mssql.VarChar(5),to).query('UPDATE dbo.TblEmpBranchWorkSchedule SET StartTime=@from,EndTime=@to WHERE EmpID=9 AND BranchID=1');
      await putScopedBooking(tx,9044,{...strictInterval,businessDate:day,startAt:start,endAt:end});
      await tx.request().input('day',mssql.Date,day).input('startClock',mssql.VarChar(5),hm(start)).input('endClock',mssql.VarChar(5),hm(end)).input('offset',mssql.Int,dayOffset)
        .query("UPDATE dbo.Bookings SET BookingDate=DATEADD(day,@offset,@day),PublicWorkDate=@day,PublicDayOffset=@offset,StartTime=@startClock,EndTime=@endClock,Source=N'website' WHERE BookingID=9044;INSERT dbo.BookingServices(BookingID,ProID,EmpID,Qty,Price,DurationMinutes) VALUES(9044,77,9,1,200,30)");
      const claims=bindBookingSlotClaimTx(tx);await txClaimBookingInterval(claims,{empId:9,branchId:1,bookingId:9044,startAt:start,endAt:end});
      const args={bookingId:9044,branchId:1,tenantId:tenant,userId:1,priority:1};
      await expect(arriveScopedBookingInTx(tx,{...args,tenantId:foreign},env)).rejects.toThrow();
      const first=await arriveScopedBookingInTx(tx,args,env);expect(first).toMatchObject({handled:true,created:true});
      const replay=await arriveScopedBookingInTx(tx,args,env);expect(replay).toMatchObject({handled:true,created:false});
      if(!first.handled||!replay.handled)throw Error('expected scoped result');expect(replay.queueTicketId).toBe(first.queueTicketId);
      const proof=await tx.request().input('ticket',mssql.Int,first.queueTicketId).query("SELECT QueueTicketID,Status,DurationMinutes,BookingID,BranchID,EmpID,EstimatedStartTime FROM dbo.QueueTickets WHERE QueueTicketID=@ticket;SELECT Status,QueueTicketID FROM dbo.Bookings WHERE BookingID=9044;SELECT COUNT(*) n FROM dbo.QueueTicketServices WHERE QueueTicketID=@ticket;SELECT COUNT(*) n FROM dbo.QueueTicketHistory WHERE QueueTicketID=@ticket;SELECT COUNT(*) n FROM dbo.QueueTickets WHERE BookingID=9044");
      const sets=proof.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0]).toMatchObject({Status:'waiting',DurationMinutes:30,BookingID:9044,BranchID:1,EmpID:9});expect(new Date(String(sets[0][0].EstimatedStartTime)).getTime()).toBe(start.getTime());expect(sets[1][0]).toMatchObject({Status:'queued',QueueTicketID:first.queueTicketId});expect(sets[2][0].n).toBe(1);expect(sets[3][0].n).toBe(1);expect(sets[4][0].n).toBe(1);expect((await claims.listByBookingId(9044)).length).toBe(6);
    });
  });

  it('scoped paid handoff closes exact original booking claims only after valid invoice, refuses mismatched invoice replay',async()=>{
    const {markHandoffCharged}=await import('@/lib/booking/cashierHandoff');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    let hid:number;
    try{
      await readyScopedTest(seed);await putScopedBooking(seed,9045,strictInterval);
      await txClaimBookingInterval(bindBookingSlotClaimTx(seed),{empId:9,branchId:1,bookingId:9045,startAt:strictInterval.startAt,endAt:strictInterval.endAt});
      await seed.request().query("INSERT dbo.BookingServices(BookingID,ProID,EmpID,Qty,Price,DurationMinutes) VALUES(9045,77,9,1,200,12)");
      const h=await seed.request().input('tenant',mssql.NVarChar(100),tenant).input('payload',mssql.NVarChar(mssql.MAX),JSON.stringify({services:[{proId:77,qty:1,source:'booked'}]})).query("INSERT dbo.TblBookingCashierHandoff(BookingID,BranchID,EmpID,TenantId,Status,PayloadJson) OUTPUT INSERTED.HandoffID VALUES(9045,1,9,@tenant,N'pending',@payload)");
      hid=h.recordset[0].HandoffID;
      await seed.request().input('marker',mssql.NVarChar(500),'CUT_HANDOFF:'+hid+'|').query("INSERT dbo.TblinvServHead(BranchID,ClientID,invDate,invType,invID,GrandTotal,PayDue,Notes2) VALUES(1,7,'2027-01-20',N'service',9045,200,0,@marker);INSERT dbo.TblinvServPayment VALUES(9045,N'service',200);INSERT dbo.TblinvServDetail VALUES(9045,N'service',77,9,1)");
      await seed.commit();
    }catch(err){await seed.rollback();throw err;}
    allowFixturePool=true;
    try{
      const args={handoffId:hid,branchId:1,tenantId:tenant,invId:9045,invType:'service'};
      expect(await markHandoffCharged({...args,invType:'wrong'})).toBe(false);
      const before=await pool!.request().query("SELECT Status FROM dbo.Bookings WHERE BookingID=9045;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9045");let sets=before.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0].Status).toBe('confirmed');expect(sets[1][0].n).toBe(3);
      expect(await markHandoffCharged(args)).toBe(true);
      const after=await pool!.request().query("SELECT Status,ConvertedInvID,ConvertedInvType FROM dbo.Bookings WHERE BookingID=9045;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9045;SELECT Status,ChargedInvID FROM dbo.TblBookingCashierHandoff WHERE BookingID=9045");sets=after.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0]).toMatchObject({Status:'completed',ConvertedInvID:9045,ConvertedInvType:'service'});expect(sets[1][0].n).toBe(0);expect(sets[2][0]).toMatchObject({Status:'charged',ChargedInvID:9045});
      expect(await markHandoffCharged(args)).toBe(true);expect(await markHandoffCharged({...args,invType:'wrong'})).toBe(false);
    }finally{
      allowFixturePool=false;await pool!.request().query("DELETE dbo.TblBookingSlotClaim WHERE BookingID=9045;DELETE dbo.TblBookingCashierHandoff WHERE BookingID=9045;DELETE dbo.BookingServices WHERE BookingID=9045;DELETE dbo.Bookings WHERE BookingID=9045;DELETE dbo.TblinvServDetail WHERE invID=9045;DELETE dbo.TblinvServPayment WHERE invID=9045;DELETE dbo.TblinvServHead WHERE invID=9045;UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
    }
  },30000);

  it('scoped linked queue completion and invoice conversion commute with exact invoice and actual service proof, releasing claims once',async()=>{
    const {mutateScopedQueueInTx}=await import('../claims/scopedQueueLifecycle');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const repository=await import('@/apps/booking/internal/bookingRepository');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce'};
    try{
      await inTransaction(async tx=>{
        await readyScopedTest(tx);
        const day=shiftBusinessDate(getCairoBusinessDate(),3);
        const begin=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'12:00',calendarDayOffset:0}));
        for(const [i,bookingId] of [9046,9047].entries()){
          const startAt=new Date(begin.getTime()+i*3600000),endAt=new Date(startAt.getTime()+1800000);
          await putScopedBooking(tx,bookingId,{...strictInterval,businessDate:day,startAt,endAt});
          await txClaimBookingInterval(bindBookingSlotClaimTx(tx),{empId:9,branchId:1,bookingId,startAt,endAt});
          await tx.request().input('id',mssql.Int,bookingId).input('start',mssql.DateTime2,startAt).input('day',mssql.Date,day).query("UPDATE dbo.Bookings SET Status=N'in_service',QueueTicketID=@id WHERE BookingID=@id;INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime,DurationMinutes,BranchID,BookingID,ClientID,ServiceStartedAt) VALUES(@id,N'FIX-BILL',8,N'in_service',9,@start,@day,SYSUTCDATETIME(),30,1,@id,7,DATEADD(minute,-5,SYSUTCDATETIME()));INSERT dbo.TblinvServHead(BranchID,ClientID,invDate,invType,invID) VALUES(1,7,@day,N'service',@id)");
          const args={ticketId:bookingId,branchId:1,tenantId:tenant,userId:1,action:'done'};
          const inv={bookingId,legacyInvId:bookingId,legacyInvType:'service'};
          if(i===0){await repository.markBookingConverted(tx,inv);expect(await mutateScopedQueueInTx(tx,args,env)).toMatchObject({handled:true,newStatus:'done'});}
          else{expect(await mutateScopedQueueInTx(tx,args,env)).toMatchObject({handled:true,newStatus:'done'});await repository.markBookingConverted(tx,inv);}
          expect((await bindBookingSlotClaimTx(tx).listByBookingId(bookingId)).length).toBe(0);
          const p=await tx.request().input('id',mssql.Int,bookingId).query("SELECT Status,ConvertedInvID,ConvertedInvType FROM dbo.Bookings WHERE BookingID=@id;SELECT Status FROM dbo.QueueTickets WHERE QueueTicketID=@id");
          const sets=p.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0]).toMatchObject({Status:'completed',ConvertedInvID:bookingId,ConvertedInvType:'service'});expect(sets[1][0].Status).toBe('done');
        }
      });
    }finally{if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;}
  });

  it('scoped announce only calls an admitted waiting ticket, supports explicit repeat without reopening completed queue',async()=>{
    const {mutateScopedQueueInTx}=await import('../claims/scopedQueueLifecycle');
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce'};
    await inTransaction(async tx=>{
      await readyScopedTest(tx);
      const day=shiftBusinessDate(getCairoBusinessDate(),4),start=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'15:00',calendarDayOffset:0}));
      await tx.request().input('day',mssql.Date,day).input('start',mssql.DateTime2,start).query("INSERT dbo.QueueTickets(QueueTicketID,TicketCode,TicketNumber,Status,EmpID,EstimatedStartTime,QueueDate,CreatedTime,DurationMinutes,BranchID,ClientID) VALUES(9048,N'FIX-ANNOUNCE',8,N'waiting',9,@start,@day,SYSUTCDATETIME(),30,1,7),(9049,N'FIX-DONE',9,N'done',9,@start,@day,SYSUTCDATETIME(),30,1,7)");
      const args={ticketId:9048,branchId:1,tenantId:tenant,userId:1,action:'announce'};
      await expect(mutateScopedQueueInTx(tx,{...args,ticketId:9049,forceAnnounce:true},env)).rejects.toThrow();
      expect(await mutateScopedQueueInTx(tx,args,env)).toMatchObject({handled:true,newStatus:'called',changed:true,empId:9,branchId:1,businessDate:day});
      expect(await mutateScopedQueueInTx(tx,args,env)).toMatchObject({handled:true,newStatus:'called',changed:false});
      expect(await mutateScopedQueueInTx(tx,{...args,forceAnnounce:true},env)).toMatchObject({handled:true,newStatus:'called',changed:true});
      const proof=await tx.request().query("SELECT Status,CalledAt,AnnouncedAt FROM dbo.QueueTickets WHERE QueueTicketID=9048;SELECT COUNT(*) n FROM dbo.QueueTicketHistory WHERE QueueTicketID=9048;SELECT Status FROM dbo.QueueTickets WHERE QueueTicketID=9049");
      const sets=proof.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0].Status).toBe('called');expect(sets[0][0].CalledAt).toBeTruthy();expect(sets[0][0].AnnouncedAt).toBeTruthy();expect(sets[1][0].n).toBe(2);expect(sets[2][0].Status).toBe('done');
    });
  });

  it('bulk development cleanup never enters pool-side queue writes when scoped lifecycle is in use',async()=>{
    const auth=await import('@/lib/api-auth');
    const guard=vi.spyOn(auth,'requireDevelopmentAdmin').mockResolvedValue({ok:true} as Awaited<ReturnType<typeof auth.requireDevelopmentAdmin>>);
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    try{
      const {POST}=await import('@/app/api/admin/cleanup-queue/route');
      const response=await POST(new NextRequest('https://fixture.invalid/api/admin/cleanup-queue',{method:'POST',body:JSON.stringify({empId:9})}));
      expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:'SCOPED_BULK_CLEANUP_UNAVAILABLE'});
    }finally{guard.mockRestore();if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;}
  });

  it('read-only scoped reconciliation works with hard OFF, reports only bounded source and claim counts, flags missing and orphan claims',async()=>{
    const {readScopedClaimsReconciliationInTx}=await import('../claims/scopedClaimsReconciliation');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const saved=scopedReleaseFixture.enabled;scopedReleaseFixture.enabled=false;
    try{
      await inTransaction(async tx=>{
        await readyScopedTest(tx);
        await tx.request().query('DELETE dbo.TblBookingSlotClaim;DELETE dbo.TblBookingHold;DELETE dbo.QueueTickets;DELETE dbo.TblBookingAddonTransferRequest;UPDATE dbo.Bookings SET Status=N\'cancelled\'');
        const day=shiftBusinessDate(getCairoBusinessDate(),5),begin=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'15:00',calendarDayOffset:0}));
        for(const [i,id] of [9050,9051].entries()){
          const startAt=new Date(begin.getTime()+i*3600000),endAt=new Date(startAt.getTime()+1800000);
          await putScopedBooking(tx,id,{...strictInterval,businessDate:day,startAt,endAt});
          await tx.request().input('id',mssql.Int,id).input('day',mssql.Date,day).input('st',mssql.VarChar(5),i===0?'15:00':'16:00').input('end',mssql.VarChar(5),i===0?'15:30':'16:30').query("UPDATE dbo.Bookings SET BookingDate=@day,PublicWorkDate=@day,PublicDayOffset=0,StartTime=@st,EndTime=@end,Source=N'website' WHERE BookingID=@id");
          if(i===0)await txClaimBookingInterval(bindBookingSlotClaimTx(tx),{empId:9,branchId:1,bookingId:id,startAt,endAt});
        }
        const before=await readScopedClaimsReconciliationInTx(tx,tenant);
        expect(before).toMatchObject({complete:true,ready:false,activeBookings:2,bookingClaimMismatches:1,orphanClaims:0});
        await txClaimBookingInterval(bindBookingSlotClaimTx(tx),{empId:9,branchId:1,bookingId:9052,startAt:new Date(begin.getTime()+7200000),endAt:new Date(begin.getTime()+9000000)});
        const unknown=await readScopedClaimsReconciliationInTx(tx,tenant);
        expect(unknown).toMatchObject({complete:false,ready:false,activeBookings:0,bookingClaimMismatches:0,orphanClaims:0});
        expect(JSON.stringify(before)).not.toContain('9050');expect(JSON.stringify(before)).not.toContain(tenant);
        expect((await bindBookingSlotClaimTx(tx).listByBookingId(9050)).length).toBe(6);expect((await bindBookingSlotClaimTx(tx).listByBookingId(9051)).length).toBe(0);expect((await bindBookingSlotClaimTx(tx).listByBookingId(9052)).length).toBe(6);
      });
    }finally{scopedReleaseFixture.enabled=saved;}
  });

  it('legacy staff create bridge admits only exact confirmed single-employee terms and stable request key, never guesses a midnight date or client',async()=>{
    const {parseScopedLegacyStaffCreate,lockScopedExistingClientInTx}=await import('../claims/scopedStaffBookingCreate');
    const valid={clientId:7,empId:9,bookingDate:'2027-01-20',startTime:'14:00',status:'confirmed',source:'phone',services:[{proId:77,qty:1,empId:9}]};
    expect(parseScopedLegacyStaffCreate(valid,'stable-request-key')).toMatchObject({clientId:7,empId:9,date:'2027-01-20',time:'14:00',dayOffset:0,serviceIds:[77],requestKey:'stable-request-key'});
    for(const bad of [{...valid,clientId:null},{...valid,empId:null},{...valid,status:'pending'},{...valid,startTime:'01:00'},{...valid,services:[{proId:77,qty:2}]},{...valid,services:[{proId:77,empId:29}]},{...valid,services:[{proId:77,price:1}]}])expect(parseScopedLegacyStaffCreate(bad,'stable-request-key')).toBeNull();
    expect(parseScopedLegacyStaffCreate(valid,null)).toBeNull();
    await inTransaction(async tx=>{
      const src=(await tx.request().query('SELECT Name,Mobile FROM dbo.TblClient WHERE ClientID=7')).recordset[0];
      expect(src).toBeTruthy();
      const {normalizePublicBookingPhone}=await import('@/lib/publicBookingHelpers');
      const args={clientId:7,tenantId:tenant,name:String(src.Name).trim(),phone:normalizePublicBookingPhone(src.Mobile??'')};
      expect(await lockScopedExistingClientInTx(tx,args)).toBe(7);
      await expect(lockScopedExistingClientInTx(tx,{...args,tenantId:foreign})).rejects.toThrow();
      await expect(lockScopedExistingClientInTx(tx,{...args,name:'Different identity'})).rejects.toThrow();
    });
  });

  it('scoped staff cancellation requires exact tenant record, source claims, and no unresolved linked dependencies',async()=>{
    const {cancelScopedStaffBookingInTx}=await import('../claims/scopedStaffBookingCancel');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce'};
    await inTransaction(async tx=>{
      await readyScopedTest(tx);const day=shiftBusinessDate(getCairoBusinessDate(),6),start=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'15:00',calendarDayOffset:0})),end=new Date(start.getTime()+1800000);
      await putScopedBooking(tx,9053,{...strictInterval,businessDate:day,startAt:start,endAt:end});
      await tx.request().input('day',mssql.Date,day).query("UPDATE dbo.Bookings SET BookingDate=@day,PublicWorkDate=@day,PublicDayOffset=0,StartTime='15:00',EndTime='15:30',Source=N'website' WHERE BookingID=9053");
      const claims=bindBookingSlotClaimTx(tx);await txClaimBookingInterval(claims,{empId:9,branchId:1,bookingId:9053,startAt:start,endAt:end});
      const args={bookingId:9053,tenantId:tenant,branchId:1,userId:1,reason:'synthetic review'};
      await expect(cancelScopedStaffBookingInTx(tx,{...args,tenantId:foreign},env)).rejects.toThrow();
      await tx.request().query("INSERT dbo.TblBookingAddonTransferRequest(BookingID,RequestID,Status) VALUES(9053,9053,N'assigned')");
      await expect(cancelScopedStaffBookingInTx(tx,args,env)).rejects.toThrow();
      expect((await claims.listByBookingId(9053)).length).toBe(6);
      await tx.request().query('DELETE dbo.TblBookingAddonTransferRequest WHERE RequestID=9053');
      expect(await cancelScopedStaffBookingInTx(tx,args,env)).toMatchObject({handled:true,cancelled:true});
      expect(await cancelScopedStaffBookingInTx(tx,args,env)).toMatchObject({handled:true,cancelled:false});
      expect((await claims.listByBookingId(9053)).length).toBe(0);
      const after=await tx.request().query("SELECT Status,CancelReason FROM dbo.Bookings WHERE BookingID=9053");expect(after.recordset[0]).toMatchObject({Status:'cancelled',CancelReason:'synthetic review'});
    });
  });

  it('development booking time migration denies scoped mode before pool access',async()=>{
    const auth=await import('@/lib/api-auth');const guard=vi.spyOn(auth,'requireDevelopmentAdmin').mockResolvedValue({ok:true} as Awaited<ReturnType<typeof auth.requireDevelopmentAdmin>>);
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    try{
      const {POST}=await import('@/app/api/admin/bookings-migrate/route');
      const response=await POST(new NextRequest('https://fixture.invalid/api/admin/bookings-migrate',{method:'POST',body:'{}'}));
      expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:'SCOPED_BOOKING_MIGRATION_UNAVAILABLE'});
    }finally{guard.mockRestore();if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;}
  });

  it('affected scoped actor proof rejects wrong tenant, wrong authorized branch and mismatched user before a move',async()=>{
    const {assertScopedAffectedActorInTx}=await import('../claims/scopedAffectedActor');
    const env={...process.env,CUT_SCOPED_SLOT_CLAIMS_MODE:'enforce'};
    await inTransaction(async tx=>{
      await readyScopedTest(tx);await putScopedBooking(tx,9054,strictInterval);
      const actor={tenantId:tenant,branchId:1,userId:1};
      expect(await assertScopedAffectedActorInTx(tx,{bookingId:9054,actor,userId:1},env)).toMatchObject({handled:true,branchId:1,empId:9});
      await expect(assertScopedAffectedActorInTx(tx,{bookingId:9054,actor:{...actor,tenantId:foreign},userId:1},env)).rejects.toThrow();
      await expect(assertScopedAffectedActorInTx(tx,{bookingId:9054,actor:{...actor,branchId:3},userId:1},env)).rejects.toThrow();
      await expect(assertScopedAffectedActorInTx(tx,{bookingId:9054,actor,userId:2},env)).rejects.toThrow();
    });
  });

  it('actual canonical staff conversion wrapper uses scoped actor before invoice/replay and serializable claim terminalization',async()=>{
    const {convertBooking}=await import('@/apps/booking/application/convertBooking');
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
    const {txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      await readyScopedTest(seed);await putScopedBooking(seed,9055,strictInterval);
      await txClaimBookingInterval(bindBookingSlotClaimTx(seed),{empId:9,branchId:1,bookingId:9055,startAt:strictInterval.startAt,endAt:strictInterval.endAt});
      await seed.request().query("UPDATE dbo.Bookings SET BookingDate='2027-01-20' WHERE BookingID=9055;INSERT dbo.BookingServices(BookingID,ProID,EmpID,Qty,Price,DurationMinutes) VALUES(9055,77,9,1,200,12)");
      await seed.commit();
    }catch(err){await seed.rollback();throw err;}
    let invoices=0;
    const makeDeps=(tid:string)=>({
      tenantId:tid,actor:{actorType:'staff',actorId:'1',tenantId:tid,membershipId:'fixture',viewLocationId:null},
      calendar:{resolveFinancialWriteContext:async()=>({scope:'SHIFT',businessDayId:1,shiftInstanceId:1,businessDate:'2027-01-20'})},
      conversion:{createServiceInvoice:async(tx:mssql.Transaction)=>{
        invoices++;await tx.request().query("INSERT dbo.TblinvServHead(BranchID,ClientID,invDate,invType,invID) VALUES(1,7,'2027-01-20',N'service',9055)");
        return {legacyInvId:9055,legacyInvType:'service'};
      }},
      publishOutbox:async()=>{},
    } as unknown as BookingSchedulingPorts);
    allowFixturePool=true;
    try{
      const args={bookingId:9055,locationId:1,userId:1,idempotencyKey:'fixture-conversion'};
      expect(await convertBooking(makeDeps(foreign),args)).toMatchObject({ok:false});expect(invoices).toBe(0);
      expect(await convertBooking(makeDeps(tenant),args)).toMatchObject({ok:true,invoiceId:9055,idempotentReplay:false});expect(invoices).toBe(1);
      expect(await convertBooking(makeDeps(foreign),args)).toMatchObject({ok:false});
      expect(await convertBooking(makeDeps(tenant),args)).toMatchObject({ok:true,invoiceId:9055,idempotentReplay:true});expect(invoices).toBe(1);
      const after=await pool!.request().query("SELECT Status,ConvertedInvID FROM dbo.Bookings WHERE BookingID=9055;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9055;SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID=9055");
      const sets=after.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0]).toMatchObject({Status:'completed',ConvertedInvID:9055});expect(sets[1][0].n).toBe(0);expect(sets[2][0].n).toBe(1);
    }finally{
      allowFixturePool=false;await pool!.request().query("DELETE dbo.TblBookingSlotClaim WHERE BookingID=9055;DELETE dbo.BookingServices WHERE BookingID=9055;DELETE dbo.Bookings WHERE BookingID=9055;DELETE dbo.TblinvServHead WHERE invID=9055;UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
    }
  },30000);

  it('actual affected staff cancel route uses exact scoped claim transaction and no cross-tenant booking mutation',async()=>{
    const auth=await import('@/lib/api-auth'),ctx=await import('@/lib/branch/context'),ops=await import('@/lib/branch/opsWriteBranch'),events=await import('@/lib/booking/bookingEventWhatsApp'),actions=await import('@/lib/booking/affectedBookings'),contact=await import('@/lib/booking/bookingCustomerContact');
    const guard=vi.spyOn(auth,'requirePageAccess').mockResolvedValue({ok:true,userId:1,tenantId:tenant} as Awaited<ReturnType<typeof auth.requirePageAccess>>);
    const branchGuard=vi.spyOn(ctx,'requireBranchOperationAccess').mockResolvedValue({branchId:1,branchCode:'GLEEM',tenantId:tenant,userId:1,canOperate:true} as Awaited<ReturnType<typeof ctx.requireBranchOperationAccess>>);
    const owner=vi.spyOn(ops,'userCanManageOpsBranchRecord').mockResolvedValue(true);
    // External notifications and affected-inbox bookkeeping are not part of the fixture DB.
    const notify=vi.spyOn(events,'scheduleCancelWhatsAppAfterCommit').mockImplementation(async()=>undefined as never);
    const resolve=vi.spyOn(actions,'resolveAffectedBookingAction').mockImplementation(async()=>undefined);
    const lookup=vi.spyOn(contact,'loadBookingCustomerContact').mockResolvedValue({branchId:1,empId:9,bookingDate:'2027-01-20'} as Awaited<ReturnType<typeof contact.loadBookingCustomerContact>>);
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore'),{txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      await readyScopedTest(seed);const day=shiftBusinessDate(getCairoBusinessDate(),7),start=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'15:00',calendarDayOffset:0})),end=new Date(start.getTime()+1800000);
      for(const [id,clientId] of [[9056,7],[9057,8]]){
        await putScopedBooking(seed,id,{...strictInterval,businessDate:day,startAt:start,endAt:end},clientId);
        await seed.request().input('id',mssql.Int,id).input('day',mssql.Date,day).query("UPDATE dbo.Bookings SET BookingDate=@day,PublicWorkDate=@day,PublicDayOffset=0,StartTime='15:00',EndTime='15:30',Source=N'website' WHERE BookingID=@id");
      }
      await txClaimBookingInterval(bindBookingSlotClaimTx(seed),{empId:9,branchId:1,bookingId:9056,startAt:start,endAt:end});
      await seed.commit();
    }catch(err){await seed.rollback();throw err;}
    allowFixturePool=true;
    try{
      const {POST}=await import('@/app/api/operations/affected-bookings/route');
      const req=(id:number)=>new NextRequest('https://fixture.invalid/api/operations/affected-bookings',{method:'POST',body:JSON.stringify({action:'cancel-booking',bookingId:id})});
      const foreignCase=await POST(req(9057));expect(foreignCase.status).toBeGreaterThanOrEqual(400);expect(notify).not.toHaveBeenCalled();
      const accepted=await POST(req(9056));expect(accepted.status).toBe(200);expect(await accepted.json()).toMatchObject({ok:true,cancelled:true});
      const check=await pool!.request().query("SELECT Status FROM dbo.Bookings WHERE BookingID=9056;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9056;SELECT Status FROM dbo.Bookings WHERE BookingID=9057");
      const sets=check.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0].Status).toBe('cancelled');expect(sets[1][0].n).toBe(0);expect(sets[2][0].Status).toBe('confirmed');
      expect(notify).toHaveBeenCalledTimes(1);expect(resolve).toHaveBeenCalledTimes(1);
    }finally{
      allowFixturePool=false;await pool!.request().query("DELETE dbo.TblBookingSlotClaim WHERE BookingID IN(9056,9057);DELETE dbo.Bookings WHERE BookingID IN(9056,9057);UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      for(const spy of [guard,branchGuard,owner,notify,resolve,lookup])spy.mockRestore();
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
    }
  },30000);

  it('actual scoped legacy staff create route calls canonical SQL writer, binds selected client and claims, replays one booking without customer mutation',async()=>{
    const ctx=await import('@/lib/branch/context'),internal=await import('@/lib/booking/internalOpsBookingRequest'),composition=await import('@/lib/bookingSchedulingComposition');
    const signed={branchId:1,branchCode:'GLEEM',tenantId:tenant,userId:1,canOperate:true};
    const branchGuard=vi.spyOn(ctx,'requireActiveBranchContext').mockResolvedValue(signed as Awaited<ReturnType<typeof ctx.requireActiveBranchContext>>);
    const internalGuard=vi.spyOn(internal,'resolveInternalOpsBookingRequest').mockResolvedValue({branchCode:'GLEEM',auth:{userId:1,canOperate:true,tenantId:tenant},bookingSource:'operations'});
    const staff={actorType:'staff' as const,actorId:'1',tenantId:tenant,membershipId:'fixture-member',viewLocationId:null};
    const actorGuard=vi.spyOn(composition,'buildStaffActorContext').mockResolvedValue(staff);
    const actualHooks=createSchedulingPortHooks({
      tenantId:tenant,actor:staff,occupancy:createLegacyWorkforceOccupancyAdapter(tenant),
      publishOutbox:(tx,event)=>publishPlatformOutboxEvent(tx,{tenantId:tenant,...event}),
    } as BookingSchedulingPorts);
    const hookGuard=vi.spyOn(composition,'buildSchedulingPortHooksForActor').mockResolvedValue(actualHooks);
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE,global=process.env.BOOKING_V2_SLOT_CLAIMS_MODE;
    process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';process.env.BOOKING_V2_SLOT_CLAIMS_MODE='off';
    // Disposable fixture only: install columns already used by canonical writer; explicit IDs in earlier tests are unchanged.
    await pool!.request().query(`ALTER TABLE dbo.TblBranch ADD BranchName NVARCHAR(80),ShortName NVARCHAR(80),Address NVARCHAR(80),Phone NVARCHAR(40),TimeZone NVARCHAR(50),BusinessDayCutoffTime TIME,DefaultOpenTime TIME,DefaultCloseTime TIME,CreatedAt DATETIME2,UpdatedAt DATETIME2,ExternalNotificationsEnabled BIT;`);
    await pool!.request().query(`ALTER TABLE dbo.Location ADD BranchCode NVARCHAR(32),Timezone NVARCHAR(50);`);
    await pool!.request().query(`UPDATE dbo.Location SET BranchCode=CASE LegacyBranchId WHEN 1 THEN N'GLEEM' WHEN 3 THEN N'CAMP_CAESAR' ELSE N'FOREIGN' END,Timezone=N'Africa/Cairo';UPDATE dbo.TblBranch SET BranchName=N'Fixture branch',TimeZone=N'Africa/Cairo',BusinessDayCutoffTime='04:00',DefaultOpenTime='09:00',DefaultCloseTime='23:00',CreatedAt=SYSUTCDATETIME(),ExternalNotificationsEnabled=0;
      UPDATE dbo.TblBranch SET BranchCode=N'CAMP_CAESAR',IsActive=1 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'active' WHERE LegacyBranchId=3;
      CREATE SEQUENCE dbo.FixtureNewBookingId AS INT START WITH 11000 INCREMENT BY 1; ALTER TABLE dbo.Bookings ADD DEFAULT NEXT VALUE FOR dbo.FixtureNewBookingId FOR BookingID;
      ALTER TABLE dbo.Bookings ADD CreatedByUserID INT NULL,PlanFingerprint NVARCHAR(128) NULL,IdempotencyRequestID BIGINT NULL;
      UPDATE dbo.TblClient SET Name=N'Ahmed Example',Mobile=N'01099999998' WHERE ClientID=7;`);
    await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
      CREATE TABLE dbo.SaaSPlan(PlanCode NVARCHAR(32) PRIMARY KEY,DisplayName NVARCHAR(100),IsPublic BIT,IsActive BIT,SortOrder INT,MaxBranches INT NULL,MaxUsers INT NULL,TrialDays INT,PastDueGraceDays INT);
      CREATE TABLE dbo.TenantSubscription(TenantId UNIQUEIDENTIFIER PRIMARY KEY,PlanCode NVARCHAR(32),Status NVARCHAR(20),Origin NVARCHAR(20),TrialStartedAt DATETIME2 NULL,TrialEndsAt DATETIME2 NULL,CurrentPeriodEndsAt DATETIME2 NULL,PastDueSince DATETIME2 NULL,SuspendedAt DATETIME2 NULL,CancelledAt DATETIME2 NULL,Revision INT);
      INSERT dbo.SaaSPlan VALUES(N'fixture',N'Synthetic plan',0,1,1,NULL,NULL,14,7);
      INSERT dbo.TenantSubscription(TenantId,PlanCode,Status,Origin,Revision) VALUES(@tenant,N'fixture',N'active',N'fixture',1);
    `);
    await pool!.request().query('ALTER TABLE dbo.TblEmpTemporaryBranchTransfer ADD TransferID INT IDENTITY(1,1);');
    const bridge=await import('../claims/scopedStaffBookingCreate'),realBridge=bridge.createScopedLegacyStaffBooking;let fixtureError='';
    const bridgeSpy=vi.spyOn(bridge,'createScopedLegacyStaffBooking').mockImplementation(async value=>{try{return await realBridge(value);}catch(err){fixtureError=String((err as {code?:string})?.code??'')+':'+String((err as Error)?.message??'');throw err;}});
    allowFixturePool=true;let bookingId:number|null=null;
    try{
      const {POST}=await import('@/app/api/bookings/route');
      const day=shiftBusinessDate(getCairoBusinessDate(),8),body={clientId:7,empId:9,bookingDate:day,startTime:'15:00',endTime:'15:30',status:'confirmed',source:'phone',services:[{proId:77,qty:1,empId:9}]};
      const request=(b:Record<string,unknown>,key='fixture-staff-canonical-insert-01')=>new NextRequest('https://fixture.invalid/api/bookings',{method:'POST',headers:{'idempotency-key':key},body:JSON.stringify(b)});
      const clientBefore=await pool!.request().query('SELECT Name,Mobile,TenantId FROM dbo.TblClient WHERE ClientID=7;SELECT COUNT(*) n FROM dbo.TblClient');
      const first=await POST(request(body)),firstData=await first.json();expect(first.status,JSON.stringify(firstData)+' '+fixtureError).toBe(201);expect(firstData).toMatchObject({idempotentReplay:false});bookingId=Number(firstData.bookingId);expect(bookingId).toBeGreaterThanOrEqual(11000);
      const replay=await POST(request(body));expect(replay.status).toBe(201);expect(await replay.json()).toMatchObject({bookingId,idempotentReplay:true});
      expect((await POST(request({...body,startTime:'16:00',endTime:'16:30'}))).status).toBe(409);
      expect((await POST(request({...body,clientId:99999999}))).status).toBe(409);
      const evidence=await pool!.request().input('id',mssql.Int,bookingId).query("SELECT b.ClientID,b.BranchID,b.AssignedEmpID,b.Status,b.Source,b.CreatedByUserID,c.TenantId FROM dbo.Bookings b JOIN dbo.TblClient c ON c.ClientID=b.ClientID WHERE b.BookingID=@id;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=@id AND EmpID=9 AND BranchID=1;SELECT ProID,EmpID,Qty,Price,DurationMinutes FROM dbo.BookingServices WHERE BookingID=@id;SELECT COUNT(*) n FROM dbo.Bookings WHERE BookingID>=11000;SELECT Name,Mobile,TenantId FROM dbo.TblClient WHERE ClientID=7;SELECT COUNT(*) n FROM dbo.TblClient");
      const sets=evidence.recordsets as Array<Array<Record<string,unknown>>>,before=clientBefore.recordsets as Array<Array<Record<string,unknown>>>;
      expect(sets[0][0]).toMatchObject({ClientID:7,BranchID:1,AssignedEmpID:9,Status:'confirmed',Source:'phone',CreatedByUserID:1});expect(String(sets[0][0].TenantId).toLowerCase()).toBe(tenant);
      expect(sets[1][0].n).toBe(6);expect(sets[2][0]).toMatchObject({ProID:77,EmpID:9,Qty:1,Price:200,DurationMinutes:30});expect(sets[3][0].n).toBe(1);
      expect(sets[4]).toEqual(before[0]);expect(sets[5]).toEqual(before[1]);
      // Canonical after-midnight booking persists calendar BookingDate = operational date + 1.
      // Actual source writer, exact claims and lifecycle helpers must agree without altering OFF legacy parsing.
      const now=(await pool!.request().query('SELECT SYSUTCDATETIME() n')).recordset[0].n as Date;
      const nightDay=getCairoBusinessDate(now),hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',hourCycle:'h23'}).format(now));
      const nightTime=hour<4?'04:30':'01:00',nightEnd=hour<4?'05:00':'01:30';
      await pool!.request().query("UPDATE dbo.TblBranch SET DefaultOpenTime='18:00',DefaultCloseTime='06:00',UpdatedAt=SYSUTCDATETIME() WHERE BranchID=1;UPDATE dbo.TblEmpBranchWorkSchedule SET StartTime='18:00',EndTime='06:00' WHERE EmpID=9 AND BranchID=1;UPDATE dbo.TblEmp SET DefaultCheckInTime='18:00',DefaultCheckOutTime='06:00' WHERE EmpID=9;DELETE dbo.TblEmpWorkSchedule WHERE EmpID=9;INSERT dbo.TblEmpWorkSchedule(EmpID,DayOfWeek,IsWorkingDay,StartTime,EndTime) SELECT 9,d,1,'18:00','06:00' FROM(VALUES(0),(1),(2),(3),(4),(5),(6))v(d)");
      const {invalidatePublicBookingBranchContextCache}=await import('@/lib/booking/publicBookingBranchContext');invalidatePublicBookingBranchContextCache('GLEEM');
      const {resolveEmployeeDayPlansBatch}=await import('@/lib/availability/resolveEmployeeDayPlan');
      const plan=(await resolveEmployeeDayPlansBatch({empIds:[9],businessDate:nightDay,branchId:1,source:'operations'})).get(9);
      const target=businessDateTimeToEpochMs({businessDate:nightDay,clockTimeHhmm:nightTime,calendarDayOffset:1});
      expect(plan?.effectiveWindows.some(w=>w.startMs<=target&&w.endMs>=target+1800000),JSON.stringify({weekly:plan?.weeklyWindows,windows:plan?.effectiveWindows,attendance:plan?.attendanceState,warnings:plan?.warnings,target,nightDay})).toBe(true);
      const night=await POST(request({...body,bookingDate:nightDay,startTime:nightTime,endTime:nightEnd,dayOffset:1},'fixture-staff-overnight-02'));
      const nightData=await night.json();expect(night.status,JSON.stringify(nightData)+' '+fixtureError).toBe(201);const nightId=Number(nightData.bookingId);
      const raw=(await pool!.request().input('id',mssql.Int,nightId).query("SELECT CONVERT(char(10),BookingDate,23) CalendarDate,CONVERT(char(10),PublicWorkDate,23) WorkDate,PublicDayOffset FROM dbo.Bookings WHERE BookingID=@id")).recordset[0];
      expect(raw).toMatchObject({CalendarDate:shiftBusinessDate(nightDay,1),WorkDate:nightDay,PublicDayOffset:1});
      const {cancelScopedStaffBookingInTx}=await import('../claims/scopedStaffBookingCancel');
      const {restoreScopedBookingInTx}=await import('../claims/scopedBookingRestore');
      const {arriveScopedBookingInTx}=await import('../claims/scopedBookingArrival');
      const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore');
      const args={bookingId:nightId,tenantId:tenant,branchId:1,userId:1};
      await inTransaction(async tx=>{
        const claims=bindBookingSlotClaimTx(tx);expect((await claims.listByBookingId(nightId)).length).toBe(6);
        expect(await cancelScopedStaffBookingInTx(tx,{...args,reason:'overnight fixture'})).toMatchObject({handled:true,cancelled:true,businessDate:nightDay});
        expect((await claims.listByBookingId(nightId)).length).toBe(0);
        expect(await restoreScopedBookingInTx(tx,args)).toMatchObject({handled:true,restored:true,businessDate:nightDay});
        expect((await claims.listByBookingId(nightId)).length).toBe(6);
        const arrival=await arriveScopedBookingInTx(tx,{...args,priority:1});
        expect(arrival).toMatchObject({handled:true,created:true,businessDate:nightDay});
        if(!arrival.handled)throw Error('expected scoped arrival');
        const linked=await tx.request().input('id',mssql.Int,arrival.queueTicketId).query("SELECT BookingID,DurationMinutes,CONVERT(char(10),QueueDate,23) QueueDate,EstimatedStartTime FROM dbo.QueueTickets WHERE QueueTicketID=@id");
        expect(linked.recordset[0]).toMatchObject({BookingID:nightId,DurationMinutes:30,QueueDate:nightDay});
        expect((await claims.listByBookingId(nightId)).length).toBe(6);
      });

    }finally{
      allowFixturePool=false;for(const spy of [branchGuard,internalGuard,actorGuard,hookGuard,bridgeSpy])spy.mockRestore();
      await pool!.request().query("DELETE dbo.TblBookingSlotClaim WHERE BookingID>=11000;DELETE dbo.BookingServices WHERE BookingID>=11000;DELETE dbo.Bookings WHERE BookingID>=11000;UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
      if(global===undefined)delete process.env.BOOKING_V2_SLOT_CLAIMS_MODE;else process.env.BOOKING_V2_SLOT_CLAIMS_MODE=global;
    }
  },60000);

  it('actual scoped legacy staff PATCH confirms, moves to exact overnight calendar slot, and marks missed booking no-show atomically',async()=>{
    const ctx=await import('@/lib/branch/context'),session=await import('@/lib/session'),ops=await import('@/lib/branch/opsWriteBranch'),composition=await import('@/lib/bookingSchedulingComposition');
    const signed={branchId:1,branchCode:'GLEEM',tenantId:tenant,userId:1,canOperate:true};
    const branchGuard=vi.spyOn(ctx,'requireActiveBranchContext').mockResolvedValue(signed as Awaited<ReturnType<typeof ctx.requireActiveBranchContext>>);
    const sessionGuard=vi.spyOn(session,'getSession').mockResolvedValue({UserID:1,TenantId:tenant} as Awaited<ReturnType<typeof session.getSession>>);
    const owner=vi.spyOn(ops,'userCanManageOpsBranchRecord').mockResolvedValue(true);
    const staff={actorType:'staff' as const,actorId:'1',tenantId:tenant,membershipId:'fixture-member',viewLocationId:null};
    const actorGuard=vi.spyOn(composition,'buildStaffActorContext').mockResolvedValue(staff);
    const actualHooks=createSchedulingPortHooks({tenantId:tenant,actor:staff,occupancy:createLegacyWorkforceOccupancyAdapter(tenant),
      publishOutbox:(tx,event)=>publishPlatformOutboxEvent(tx,{tenantId:tenant,...event})} as BookingSchedulingPorts);
    const hookGuard=vi.spyOn(composition,'buildSchedulingPortHooksForActor').mockResolvedValue(actualHooks);
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore'),{txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE,global=process.env.BOOKING_V2_SLOT_CLAIMS_MODE;
    process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';process.env.BOOKING_V2_SLOT_CLAIMS_MODE='off';
    const day=shiftBusinessDate(getCairoBusinessDate(),9),past=shiftBusinessDate(getCairoBusinessDate(),-1);
    const start=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'20:00',calendarDayOffset:0})),end=new Date(start.getTime()+1800000);
    const missed=new Date(businessDateTimeToEpochMs({businessDate:past,clockTimeHhmm:'19:00',calendarDayOffset:0}));
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      await readyScopedTest(seed);
      await seed.request().query("UPDATE dbo.TblEmpBranchWorkSchedule SET StartTime='18:00',EndTime='06:00' WHERE EmpID=9 AND BranchID=1");
      await putScopedBooking(seed,9060,{...strictInterval,businessDate:day,startAt:start,endAt:end});
      await putScopedBooking(seed,9061,{...strictInterval,businessDate:past,startAt:missed,endAt:new Date(missed.getTime()+1800000)});
      await seed.request().input('day',mssql.Date,day).input('past',mssql.Date,past).query("UPDATE dbo.Bookings SET Status=N'pending',BookingDate=@day,PublicWorkDate=@day,PublicDayOffset=0,StartTime='20:00',EndTime='20:30',Source=N'phone' WHERE BookingID=9060;UPDATE dbo.Bookings SET BookingDate=@past,PublicWorkDate=@past,PublicDayOffset=0,StartTime='19:00',EndTime='19:30',Source=N'phone' WHERE BookingID=9061;INSERT dbo.BookingServices(BookingID,ProID,EmpID,Qty,Price,DurationMinutes) VALUES(9060,77,9,1,200,30),(9061,77,9,1,200,30)");
      const claims=bindBookingSlotClaimTx(seed);await txClaimBookingInterval(claims,{empId:9,branchId:1,bookingId:9060,startAt:start,endAt:end});await txClaimBookingInterval(claims,{empId:9,branchId:1,bookingId:9061,startAt:missed,endAt:new Date(missed.getTime()+1800000)});
      await seed.commit();
    }catch(err){await seed.rollback();throw err;}
    allowFixturePool=true;
    try{
      const {PATCH}=await import('@/app/api/bookings/[id]/route');
      const patch=async(id:number,body:Record<string,unknown>)=>PATCH(new NextRequest('https://fixture.invalid/api/bookings/'+id,{method:'PATCH',body:JSON.stringify(body)}),{params:Promise.resolve({id:String(id)})});
      const confirmed=await patch(9060,{action:'confirm'});expect(confirmed.status).toBe(200);
      const replay=await patch(9060,{action:'confirm'});expect(replay.status).toBe(200);
      const initial=await pool!.request().query("SELECT Status FROM dbo.Bookings WHERE BookingID=9060;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9060");let rows=initial.recordsets as Array<Array<Record<string,unknown>>>;expect(rows[0][0].Status).toBe('confirmed');expect(rows[1][0].n).toBe(6);
      const rejected=await patch(9060,{action:'no_show'});expect(rejected.status).toBeGreaterThanOrEqual(400);
      const moved=await patch(9060,{action:'reschedule',rescheduleDate:shiftBusinessDate(day,1),rescheduleTime:'01:00',empId:9});expect(moved.status,JSON.stringify(await moved.clone().json())).toBe(200);
      const target=businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'01:00',calendarDayOffset:1});
      const after=await pool!.request().query("SELECT Status,CONVERT(char(10),BookingDate,23) CalendarDate,CONVERT(char(10),PublicWorkDate,23) WorkDate,PublicDayOffset,AbsoluteStartUtc FROM dbo.Bookings WHERE BookingID=9060;SELECT AbsoluteSlotStartUtc FROM dbo.TblBookingSlotClaim WHERE BookingID=9060 ORDER BY AbsoluteSlotStartUtc");
      rows=after.recordsets as Array<Array<Record<string,unknown>>>;expect(rows[0][0]).toMatchObject({Status:'rescheduled',CalendarDate:shiftBusinessDate(day,1),WorkDate:day,PublicDayOffset:1});expect(new Date(String(rows[0][0].AbsoluteStartUtc)).getTime()).toBe(target);expect(rows[1].map(x=>new Date(String(x.AbsoluteSlotStartUtc)).getTime())).toEqual(absoluteSlotStartsForInterval({startAt:new Date(target),endAt:new Date(target+1800000)}));
      const publicApi=await import('@/apps/booking/public'),realMove=publicApi.rescheduleOpsBooking;let replayError='';
      const replayProbe=vi.spyOn(publicApi,'rescheduleOpsBooking').mockImplementation(async input=>{try{return await realMove(input)}catch(err){replayError=String(err);throw err;}});
      try{const replayMove=await patch(9060,{action:'reschedule',rescheduleDate:shiftBusinessDate(day,1),rescheduleTime:'01:00',empId:9});expect(replayMove.status,replayError).toBe(200);}finally{replayProbe.mockRestore();}
      const replayProof=await pool!.request().query("SELECT Notes FROM dbo.Bookings WHERE BookingID=9060;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9060");const replayRows=replayProof.recordsets as Array<Array<Record<string,unknown>>>;expect(String(replayRows[0][0].Notes).split('تعديل وقت بالسحب').length).toBe(2);expect(replayRows[1][0].n).toBe(6);
      const noshow=await patch(9061,{action:'no_show'});expect(noshow.status).toBe(200);expect((await patch(9061,{action:'no_show'})).status).toBe(200);
      const missedProof=await pool!.request().query("SELECT Status FROM dbo.Bookings WHERE BookingID=9061;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9061");
      rows=missedProof.recordsets as Array<Array<Record<string,unknown>>>;expect(rows[0][0].Status).toBe('no_show');expect(rows[1][0].n).toBe(0);
    }finally{
      allowFixturePool=false;for(const spy of [branchGuard,sessionGuard,owner,actorGuard,hookGuard])spy.mockRestore();
      await pool!.request().query("DELETE dbo.TblBookingSlotClaim WHERE BookingID IN(9060,9061);DELETE dbo.BookingServices WHERE BookingID IN(9060,9061);DELETE dbo.Bookings WHERE BookingID IN(9060,9061);UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
      if(global===undefined)delete process.env.BOOKING_V2_SLOT_CLAIMS_MODE;else process.env.BOOKING_V2_SLOT_CLAIMS_MODE=global;
    }
  },60000);


  it('actual operations advisory/commit binds authorized record actor and detail arrival/service uses exactly linked queue lifecycle',async()=>{
    const ctx=await import('@/lib/branch/context'),session=await import('@/lib/session'),auth=await import('@/lib/api-auth'),ops=await import('@/lib/branch/opsWriteBranch'),composition=await import('@/lib/bookingSchedulingComposition');
    const signed={branchId:1,branchCode:'GLEEM',tenantId:tenant,userId:1,canOperate:true};
    const guards=[
      vi.spyOn(ctx,'requireActiveBranchContext').mockResolvedValue(signed as Awaited<ReturnType<typeof ctx.requireActiveBranchContext>>),
      vi.spyOn(ctx,'requireBranchOperationAccess').mockResolvedValue(signed as Awaited<ReturnType<typeof ctx.requireBranchOperationAccess>>),
      vi.spyOn(session,'getSession').mockResolvedValue({UserID:1,TenantId:tenant} as Awaited<ReturnType<typeof session.getSession>>),
      vi.spyOn(auth,'requireTenantSession').mockResolvedValue({UserID:1,TenantId:tenant} as Awaited<ReturnType<typeof auth.requireTenantSession>>),
    ];
    const owner=vi.spyOn(ops,'userCanManageOpsBranchRecord').mockResolvedValue(true);
    const staff={actorType:'staff' as const,actorId:'1',tenantId:tenant,membershipId:'fixture-member',viewLocationId:null};
    const actorGuard=vi.spyOn(composition,'buildStaffActorContext').mockResolvedValue(staff);
    const hooks=createSchedulingPortHooks({tenantId:tenant,actor:staff,occupancy:createLegacyWorkforceOccupancyAdapter(tenant),publishOutbox:(tx,event)=>publishPlatformOutboxEvent(tx,{tenantId:tenant,...event})} as BookingSchedulingPorts);
    const hookGuard=vi.spyOn(composition,'buildSchedulingPortHooksForActor').mockResolvedValue(hooks);
    const {bindBookingSlotClaimTx}=await import('../claims/BookingSlotClaimSqlStore'),{txClaimBookingInterval}=await import('../claims/slotClaimOps');
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE,global=process.env.BOOKING_V2_SLOT_CLAIMS_MODE,latch=scopedReleaseFixture.enabled;
    process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';process.env.BOOKING_V2_SLOT_CLAIMS_MODE='off';
    const day=shiftBusinessDate(getCairoBusinessDate(),10),start=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'20:00'})),end=new Date(start.getTime()+1800000);
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      await readyScopedTest(seed);
      await seed.request().query("IF OBJECT_ID(N'dbo.TblUser',N'U') IS NULL CREATE TABLE dbo.TblUser(UserID INT PRIMARY KEY,UserName NVARCHAR(80));IF COL_LENGTH(N'dbo.Bookings',N'CreatedAt') IS NULL ALTER TABLE dbo.Bookings ADD CreatedAt DATETIME2 NULL; UPDATE dbo.TblEmpBranchWorkSchedule SET StartTime='18:00',EndTime='06:00' WHERE EmpID=9 AND BranchID=1");
      await putScopedBooking(seed,9070,{...strictInterval,businessDate:day,startAt:start,endAt:end});
      await seed.request().input('day',mssql.Date,day).query("UPDATE dbo.Bookings SET Status=N'confirmed',BookingDate=@day,PublicWorkDate=@day,PublicDayOffset=0,StartTime='20:00',EndTime='20:30',Source=N'phone' WHERE BookingID=9070;INSERT dbo.BookingServices(BookingID,ProID,EmpID,Qty,Price,DurationMinutes) VALUES(9070,77,9,1,200,30)");
      await txClaimBookingInterval(bindBookingSlotClaimTx(seed),{empId:9,branchId:1,bookingId:9070,startAt:start,endAt:end});await seed.commit();
    }catch(err){await seed.rollback();throw err;}
    allowFixturePool=true;
    try{
      const detail=await import('@/app/api/bookings/[id]/route'),move=await import('@/app/api/operations/bookings/[id]/reschedule/route'),validate=await import('@/app/api/operations/bookings/[id]/validate-move/route'),arrival=await import('@/app/api/operations/bookings/[id]/arrive/route');
      const context=(id:number)=>({params:Promise.resolve({id:String(id)})});
      const req=(path:string,method:string,body?:object)=>new NextRequest('https://fixture.invalid'+path,{method,...(body?{body:JSON.stringify(body)}:{})});
      const target=businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'01:00',calendarDayOffset:1});
      const body={newStartAt:new Date(target).toISOString(),operationalDate:day,targetEmpId:9,source:'whatsapp_ai_management',branchId:3};
      const movePath='/api/operations/bookings/9070/reschedule',valPath='/api/operations/bookings/9070/validate-move';
      owner.mockResolvedValueOnce(false);const denied=await move.PATCH(req(movePath,'PATCH',body),context(9070));expect(denied.status).toBe(404);
      owner.mockResolvedValueOnce(false);const deniedPreview=await validate.POST(req(valPath,'POST',body),context(9070));expect(deniedPreview.status).toBe(404);
      const intact=(await pool!.request().query('SELECT AbsoluteStartUtc FROM dbo.Bookings WHERE BookingID=9070')).recordset[0];expect(new Date(intact.AbsoluteStartUtc).getTime()).toBe(start.getTime());
      const preview=await validate.POST(req(valPath,'POST',body),context(9070));expect(preview.status).toBe(200);expect(await preview.json()).toMatchObject({valid:true});
      const moved=await move.PATCH(req(movePath,'PATCH',body),context(9070));expect(moved.status,JSON.stringify(await moved.clone().json())).toBe(200);
      expect((await move.PATCH(req(movePath,'PATCH',body),context(9070))).status).toBe(200);
      const after=await pool!.request().query("SELECT BranchID,Notes,CONVERT(char(10),BookingDate,23) CalendarDate,CONVERT(char(10),PublicWorkDate,23) WorkDate,PublicDayOffset FROM dbo.Bookings WHERE BookingID=9070;SELECT AbsoluteSlotStartUtc FROM dbo.TblBookingSlotClaim WHERE BookingID=9070 ORDER BY AbsoluteSlotStartUtc");
      const rows=after.recordsets as Array<Array<Record<string,unknown>>>;expect(rows[0][0]).toMatchObject({BranchID:1,CalendarDate:shiftBusinessDate(day,1),WorkDate:day,PublicDayOffset:1});expect(String(rows[0][0].Notes)).not.toContain('واتساب AI');expect(String(rows[0][0].Notes).split('تعديل وقت بالسحب').length).toBe(2);expect(rows[1].map(x=>new Date(String(x.AbsoluteSlotStartUtc)).getTime())).toEqual(absoluteSlotStartsForInterval({startAt:new Date(target),endAt:new Date(target+1800000)}));
      const now=(await pool!.request().query('SELECT SYSUTCDATETIME() n')).recordset[0].n as Date,currentDay=getCairoBusinessDate(now),currentStart=new Date(Math.ceil((now.getTime()+15*60000)/300000)*300000),currentEnd=new Date(currentStart.getTime()+1800000);
      const hm=(d:Date)=>new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);
      const hour=Number(hm(now).slice(0,2)),calendar=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(currentStart),offset=calendar===currentDay?0:1;
      const from=hour<4?'23:00':hour>=22?'21:00':'00:00',to=hour<4?'06:00':hour>=22?'06:00':'23:59';
      const arrivalSeed=new mssql.Transaction(pool!);await arrivalSeed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
      try{
        await arrivalSeed.request().input('from',mssql.VarChar(5),from).input('to',mssql.VarChar(5),to).query("UPDATE dbo.TblEmpBranchWorkSchedule SET StartTime=@from,EndTime=@to WHERE EmpID=9 AND BranchID=1");
        await putScopedBooking(arrivalSeed,9071,{...strictInterval,businessDate:currentDay,startAt:currentStart,endAt:currentEnd});await putScopedBooking(arrivalSeed,9072,{...strictInterval,businessDate:currentDay,startAt:currentStart,endAt:currentEnd});
        await arrivalSeed.request().input('day',mssql.Date,currentDay).input('calendar',mssql.Date,calendar).input('offset',mssql.Int,offset).input('st',mssql.VarChar(5),hm(currentStart)).input('end',mssql.VarChar(5),hm(currentEnd)).query("UPDATE dbo.Bookings SET Status=N'pending',BookingDate=@calendar,PublicWorkDate=@day,PublicDayOffset=@offset,StartTime=@st,EndTime=@end,Source=N'phone' WHERE BookingID=9071;UPDATE dbo.Bookings SET Status=N'cancelled',BookingDate=@calendar,PublicWorkDate=@day,PublicDayOffset=@offset,StartTime=@st,EndTime=@end,Source=N'phone' WHERE BookingID=9072;INSERT dbo.BookingServices(BookingID,ProID,EmpID,Qty,Price,DurationMinutes) VALUES(9071,77,9,1,200,30)");
        await txClaimBookingInterval(bindBookingSlotClaimTx(arrivalSeed),{empId:9,branchId:1,bookingId:9071,startAt:currentStart,endAt:currentEnd});await arrivalSeed.commit();
      }catch(err){await arrivalSeed.rollback();throw err;}
      const detailPath='/api/bookings/9071';
      scopedReleaseFixture.enabled=false;try{const off=await detail.GET(req(detailPath,'GET'),context(9071));expect(off.status).toBe(200);expect((await off.json()).booking.scopedCanonicalArrival).toBeUndefined();}finally{scopedReleaseFixture.enabled=latch;}
      const on=await detail.GET(req(detailPath,'GET'),context(9071));expect(on.status).toBe(200);expect((await on.json()).booking.scopedCanonicalArrival).toBe(true);
      const received=await arrival.POST(req('/api/operations/bookings/9071/arrive','POST',{priority:1}),context(9071));expect(received.status,JSON.stringify(await received.clone().json())).toBe(201);const ticket=(await received.json()).queueTicketId;
      const replay=await arrival.POST(req('/api/operations/bookings/9071/arrive','POST',{priority:1}),context(9071));expect(replay.status).toBe(200);expect((await replay.json()).queueTicketId).toBe(ticket);
      const patch=(id:number,action:string)=>detail.PATCH(req('/api/bookings/'+id,'PATCH',{action}),context(id));
      await pool!.request().query("UPDATE dbo.Bookings SET Status=N'arrived' WHERE BookingID=9072");
      expect((await patch(9072,'start_service')).status).toBe(409);
      await pool!.request().query('DELETE dbo.Bookings WHERE BookingID=9072');
      const started=await patch(9071,'start_service');expect(started.status,JSON.stringify(await started.clone().json())).toBe(200);
      expect((await patch(9071,'start_service')).status).toBe(200);
      const completed=await patch(9071,'complete');expect(completed.status,JSON.stringify(await completed.clone().json())).toBe(200);expect((await patch(9071,'complete')).status).toBe(200);
      const proof=await pool!.request().input('ticket',mssql.Int,ticket).query("SELECT Status,QueueTicketID FROM dbo.Bookings WHERE BookingID=9071;SELECT Status FROM dbo.QueueTickets WHERE QueueTicketID=@ticket;SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9071;SELECT COUNT(*) n FROM dbo.QueueTicketHistory WHERE QueueTicketID=@ticket;SELECT COUNT(*) n FROM dbo.QueueTickets WHERE BookingID=9071");
      const actual=proof.recordsets as Array<Array<Record<string,unknown>>>;expect(actual[0][0]).toMatchObject({Status:'completed',QueueTicketID:ticket});expect(actual[1][0].Status).toBe('done');expect(actual[2][0].n).toBe(0);expect(actual[3][0].n).toBe(3);expect(actual[4][0].n).toBe(1);
    }finally{
      allowFixturePool=false;scopedReleaseFixture.enabled=latch;for(const spy of [...guards,owner,actorGuard,hookGuard])spy.mockRestore();
      await pool!.request().query("DELETE dbo.QueueTicketHistory WHERE QueueTicketID IN(SELECT QueueTicketID FROM dbo.QueueTickets WHERE BookingID=9071);DELETE dbo.QueueTicketServices WHERE QueueTicketID IN(SELECT QueueTicketID FROM dbo.QueueTickets WHERE BookingID=9071);DELETE dbo.QueueTickets WHERE BookingID=9071;DELETE dbo.TblBookingSlotClaim WHERE BookingID IN(9070,9071,9072);DELETE dbo.BookingServices WHERE BookingID IN(9070,9071,9072);DELETE dbo.Bookings WHERE BookingID IN(9070,9071,9072);UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
      if(global===undefined)delete process.env.BOOKING_V2_SLOT_CLAIMS_MODE;else process.env.BOOKING_V2_SLOT_CLAIMS_MODE=global;
    }
  },60000);

  it('actual signed scoped selected/unassigned/quick queue creation proves exact service qty/tenant/client and rolls back line failure',async()=>{
    const ctx=await import('@/lib/branch/context'),session=await import('@/lib/session'),composition=await import('@/lib/queueSchedulingComposition');
    const signed={branchId:1,branchCode:'GLEEM',tenantId:tenant,userId:1,canOperate:true};
    const guards=[vi.spyOn(ctx,'requireBranchOperationAccess').mockResolvedValue(signed as Awaited<ReturnType<typeof ctx.requireBranchOperationAccess>>),vi.spyOn(session,'getSession').mockResolvedValue({UserID:1,TenantId:tenant} as Awaited<ReturnType<typeof session.getSession>>)];
    const {createQueuePortHooks}=await import('@/apps/queue/internal/queuePortAdapter');
    const staff={actorType:'staff' as const,actorId:'1',tenantId:tenant,membershipId:'fixture-member',viewLocationId:null};
    const actorGuard=vi.spyOn(composition,'buildStaffActorContext').mockResolvedValue(staff);
    const hooks=createQueuePortHooks({tenantId:tenant,actor:staff,occupancy:createLegacyWorkforceOccupancyAdapter(tenant),publishOutbox:(tx,event)=>publishPlatformOutboxEvent(tx,{tenantId:tenant,...event})} as import('@/apps/queue/public/ports').QueueSchedulingPorts);
    const hookGuard=vi.spyOn(composition,'buildQueuePortHooksForActor').mockResolvedValue(hooks);
    const old=process.env.CUT_SCOPED_SLOT_CLAIMS_MODE,global=process.env.BOOKING_V2_SLOT_CLAIMS_MODE;
    process.env.CUT_SCOPED_SLOT_CLAIMS_MODE='enforce';process.env.BOOKING_V2_SLOT_CLAIMS_MODE='off';
    const {QUICK_QUEUE_SERVICE_ID}=await import('@/lib/quickQueueConfig');
    const seed=new mssql.Transaction(pool!);await seed.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
    let baseline=0;
    try{
      await readyScopedTest(seed);
      await seed.request().query("IF COL_LENGTH(N'dbo.TblEmpBranchAssignment',N'ID') IS NULL ALTER TABLE dbo.TblEmpBranchAssignment ADD ID INT IDENTITY(1,1)");
      const now=(await seed.request().query('SELECT SYSUTCDATETIME() n')).recordset[0].n as Date,hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',hour:'2-digit',hourCycle:'h23'}).format(now));
      const from=hour<4?'23:00':hour>=21?'20:00':'00:00',to=hour<4||hour>=21?'06:00':'23:59';
      await seed.request().input('from',mssql.VarChar(5),from).input('to',mssql.VarChar(5),to).query("UPDATE dbo.TblEmpBranchWorkSchedule SET StartTime=@from,EndTime=@to WHERE EmpID=9 AND BranchID=1;UPDATE dbo.TblEmp SET DefaultCheckInTime=@from,DefaultCheckOutTime=@to WHERE EmpID=9");
      await seed.request().input('q',mssql.Int,QUICK_QUEUE_SERVICE_ID).input('tenant',mssql.UniqueIdentifier,tenant).input('foreign',mssql.UniqueIdentifier,foreign).query(`
        IF NOT EXISTS(SELECT 1 FROM dbo.TblPro WHERE ProID=@q) INSERT dbo.TblPro(ProID,TenantId,ProName,ProNameAr,SPrice1,DurationMinutes,isDeleted,ProType,CatID) VALUES(@q,@tenant,N'Quick fixture',N'خدمة',200,30,0,N'service',1);
        INSERT dbo.TblPro(ProID,TenantId,ProName,ProNameAr,SPrice1,DurationMinutes,isDeleted,ProType,CatID) VALUES(9077,@tenant,N'Unknown duration fixture',N'اختبار',200,NULL,0,N'service',1),(9078,@foreign,N'Foreign fixture',N'اختبار',200,30,0,N'service',1);
      `);
      baseline=Number((await seed.request().query("SELECT ISNULL(MAX(QueueTicketID),0) n FROM dbo.QueueTickets")).recordset[0].n);
      await seed.commit();
    }catch(err){await seed.rollback();throw err;}
    allowFixturePool=true;let fixtureError='';
    const scopedModule=await import('../claims/scopedExactQueueCreate'),realCreate=scopedModule.createScopedExactQueueTicket;
    const proofSpy=vi.spyOn(scopedModule,'createScopedExactQueueTicket').mockImplementation(async input=>{try{return await realCreate(input)}catch(err){fixtureError=String(err);throw err;}});
    try{
      const {POST}=await import('@/app/api/queue/route'),quick=await import('@/app/api/operations/queue/quick/route');
      const call=(body:Record<string,unknown>)=>POST(new NextRequest('https://fixture.invalid/api/queue',{method:'POST',body:JSON.stringify(body)}));
      const body={clientId:7,empId:9,priority:0,services:[{proId:77,qty:2,price:1,durationMinutes:1}],notes:'fixture-scope-queue'};
      const invalid=await call({...body,clientId:70});expect(invalid.status).toBeGreaterThanOrEqual(400);
      expect((await call({...body,services:[{proId:9077,qty:1}]})).status).toBeGreaterThanOrEqual(400);
      expect((await call({...body,services:[{proId:9078,qty:1}]})).status).toBeGreaterThanOrEqual(400);
      const first=await call(body);expect(first.status,JSON.stringify(await first.clone().json())+' '+fixtureError).toBe(201);const data=await first.json();expect(data.ticket).toMatchObject({empId:9,clientId:7,durationMinutes:60});
      const id=Number(data.ticketId),proof=await pool!.request().input('id',mssql.Int,id).query("SELECT ClientID,EmpID,BranchID,DurationMinutes,CreatedByUserID FROM dbo.QueueTickets WHERE QueueTicketID=@id;SELECT ProID,Qty,DurationMinutes,Price FROM dbo.QueueTicketServices WHERE QueueTicketID=@id;SELECT COUNT(*) n FROM dbo.QueueTicketHistory WHERE QueueTicketID=@id");
      let rows=proof.recordsets as Array<Array<Record<string,unknown>>>;expect(rows[0][0]).toMatchObject({ClientID:7,EmpID:9,BranchID:1,DurationMinutes:60,CreatedByUserID:1});expect(rows[1]).toEqual([{ProID:77,Qty:2,DurationMinutes:30,Price:200}]);expect(rows[2][0].n).toBe(1);
      const count=async()=>Number((await pool!.request().input('baseline',mssql.Int,baseline).query("SELECT COUNT(*) n FROM dbo.QueueTickets WHERE QueueTicketID>@baseline")).recordset[0].n);
      const before=await count();await pool!.request().batch("CREATE TRIGGER dbo.FixtureFailQueueLine ON dbo.QueueTicketServices AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE ProID=77) THROW 51800,'fixture line failure',1; END");
      try{expect((await call({...body,clientId:null,services:[{proId:77,qty:1}]})).status).toBeGreaterThanOrEqual(400);expect(await count()).toBe(before);}finally{await pool!.request().batch("DROP TRIGGER dbo.FixtureFailQueueLine");}
      const nearestBody={...body,clientId:null,empId:null,services:[{proId:77,qty:1}]};
      const concurrent=await Promise.all([call(nearestBody),call(nearestBody)]);expect(concurrent.some(r=>r.status===201),fixtureError).toBe(true);
      for(const response of concurrent)if(response.status===201)expect((await response.json()).ticket).toMatchObject({empId:9,durationMinutes:30});else expect(response.status).toBeGreaterThanOrEqual(400);
      const intervals=(await pool!.request().input('base',mssql.Int,baseline).query("SELECT EstimatedStartTime,DurationMinutes FROM dbo.QueueTickets WHERE QueueTicketID>@base AND EmpID=9 ORDER BY EstimatedStartTime")).recordset;
      for(let i=1;i<intervals.length;i++)expect(new Date(intervals[i].EstimatedStartTime).getTime()).toBeGreaterThanOrEqual(new Date(intervals[i-1].EstimatedStartTime).getTime()+intervals[i-1].DurationMinutes*60000);
      const q=await quick.POST();expect(q.status,JSON.stringify(await q.clone().json())+' '+fixtureError).toBe(200);expect(await q.json()).toMatchObject({ok:true,empId:9,serviceDurationMinutes:30});
      const preForeign=await count();await pool!.request().input('q',mssql.Int,QUICK_QUEUE_SERVICE_ID).input('foreign',mssql.UniqueIdentifier,foreign).query('UPDATE dbo.TblPro SET TenantId=@foreign WHERE ProID=@q');
      try{expect((await quick.POST()).status).toBeGreaterThanOrEqual(400);expect(await count()).toBe(preForeign);}finally{await pool!.request().input('q',mssql.Int,QUICK_QUEUE_SERVICE_ID).input('tenant',mssql.UniqueIdentifier,tenant).query('UPDATE dbo.TblPro SET TenantId=@tenant WHERE ProID=@q');}
    }finally{
      allowFixturePool=false;for(const spy of [...guards,actorGuard,hookGuard,proofSpy])spy.mockRestore();
      await pool!.request().input('base',mssql.Int,baseline).query("DELETE dbo.QueueTicketHistory WHERE QueueTicketID>@base;DELETE dbo.QueueTicketServices WHERE QueueTicketID>@base;DELETE dbo.QueueTickets WHERE QueueTicketID>@base;DELETE dbo.TblPro WHERE ProID IN(9077,9078);UPDATE dbo.TblBranch SET BranchCode=N'INACTIVE',IsActive=0 WHERE BranchID=3;UPDATE dbo.Location SET Status=N'inactive' WHERE LegacyBranchId=3");
      if(old===undefined)delete process.env.CUT_SCOPED_SLOT_CLAIMS_MODE;else process.env.CUT_SCOPED_SLOT_CLAIMS_MODE=old;
      if(global===undefined)delete process.env.BOOKING_V2_SLOT_CLAIMS_MODE;else process.env.BOOKING_V2_SLOT_CLAIMS_MODE=global;
    }
  },120000);
});
