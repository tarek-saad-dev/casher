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
import { compareAndSetStaffBookingStatus } from '@/lib/booking/staffBookingStatusCas';
import { recordCurrentBookingOfferRedemptions } from '@/lib/pricing/bookingOfferPos';
import { insertCurrentBookingHandoff } from '@/lib/booking/cashierHandoff';
import { POST } from '@/app/api/public/cut-club/booking/cancel/route';
import { GET } from '@/app/api/public/cut-club/booking/upcoming/route';
const notification=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/booking/bookingEventWhatsApp',()=>({scheduleCancelWhatsAppAfterCommit:notification}));

const tenant = '413d433e-f36b-1410-8820-009ec495c7e1';
const foreignTenant = '513d433e-f36b-1410-8820-009ec495c7e2';
const phone = '01011112222';
const bff = 'fixture-only-member-booking-bff-key-123456789012345';
let sessionToken = '';
let approved = false;
const request=(token:string,code:string,requestId=randomUUID())=>POST(new NextRequest('https://fixture.example/api/public/cut-club/booking/cancel',{method:'POST',headers:{authorization:'Bearer '+bff,'x-cut-club-session':token,'content-type':'application/json'},body:JSON.stringify({code,requestId})}));

describe.skipIf(!enabled)('signed member cancellation actual disposable SQL acceptance', () => {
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
    process.env.CUT_CLUB_MEMBER_CANCELLATION_ENABLED = 'true';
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
      CREATE TABLE dbo.TblinvServHead(BranchID INT,ClientID INT,invDate DATE,invType NVARCHAR(20));
      CREATE TABLE dbo.TblBranch(BranchID INT PRIMARY KEY, BranchCode NVARCHAR(30), BranchName NVARCHAR(80), Address NVARCHAR(100), Phone NVARCHAR(30), IsActive BIT NOT NULL DEFAULT 1);
      CREATE TABLE dbo.Location(LocationId UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(), TenantId UNIQUEIDENTIFIER, LegacyBranchId INT, Status NVARCHAR(16));
      CREATE TABLE dbo.TblEmp(EmpID INT PRIMARY KEY, TenantId UNIQUEIDENTIFIER, EmpName NVARCHAR(80),isActive BIT NOT NULL DEFAULT 1);
      CREATE TABLE dbo.TblPro(ProID INT PRIMARY KEY, TenantId UNIQUEIDENTIFIER, ProName NVARCHAR(80), ProNameAr NVARCHAR(80));
      CREATE TABLE dbo.Bookings(BookingID INT PRIMARY KEY, BookingCode NVARCHAR(32), BranchID INT, ClientID INT, AssignedEmpID INT,
        BookingDate DATE, StartTime TIME, EndTime TIME, Status NVARCHAR(24), Notes NVARCHAR(500), Source NVARCHAR(30), 
        PublicWorkDate DATE, PublicDayOffset TINYINT, AbsoluteStartUtc DATETIME2, AbsoluteEndUtc DATETIME2, CancelledAt DATETIME2 NULL);
      CREATE TABLE dbo.BookingServices(BookingID INT, ProID INT, Price DECIMAL(12,2), DurationMinutes INT);
      INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES
        (901,'${tenant}','${phone}',N'عميل اختبار الحجز'),
        (902,'${tenant}','01022223333',N'عميل محلي آخر'),
        (903,'${foreignTenant}','${phone}',N'عميل منشأة أخرى');
      INSERT dbo.TblBranch(BranchID,BranchCode,BranchName,Address,Phone) VALUES (1,'GLEEM','Gleem',NULL,NULL),(3,'CAMP_CAESAR','Camp Caesar',NULL,NULL),(903,'FOREIGN','Foreign',NULL,NULL),(4,'EXTRA','Extra',NULL,NULL);
      INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES
        ('${tenant}',1,'active'),('${tenant}',3,'active'),('${foreignTenant}',903,'active'),('${tenant}',4,'active');
      INSERT dbo.TblEmp(EmpID,TenantId,EmpName) VALUES (901,'${tenant}',N'حلاق اختبار'),(903,'${foreignTenant}',N'حلاق آخر');
      INSERT dbo.TblPro VALUES (901,'${tenant}','Hair Cut',N'حلاقة شعر'),(902,'${tenant}','Service 2',N'خدمة 2'),
        (903,'${tenant}','Service 3',N'خدمة 3'),(904,'${tenant}','Service 4',N'خدمة 4');
      DECLARE @day DATE = CAST(DATEADD(DAY,1,SYSUTCDATETIME()) AS date);
      DECLARE @start DATETIME2 = DATEADD(DAY,1,SYSUTCDATETIME());
      DECLARE @end DATETIME2 = DATEADD(MINUTE,30,@start);
      INSERT dbo.Bookings VALUES
        (901,'BK-AAAA',1,901,901,@day,'10:00','10:30','confirmed',N'fixture private note','website',@day,0,@start,@end,NULL),
        (902,'BK-BBBB',3,901,901,@day,'11:00','11:30','pending',NULL,'website',@day,0,DATEADD(HOUR,1,@start),DATEADD(HOUR,1,@end),NULL),
        (903,'BK-CCCC',903,903,903,@day,'12:00','12:30','confirmed',NULL,'website',@day,0,@start,@end,NULL),
        (904,'BK-DDDD',1,902,901,@day,'12:00','12:30','confirmed',NULL,'website',@day,0,@start,@end,NULL),
        (905,'BK-EEEE',903,901,903,@day,'12:00','12:30','confirmed',NULL,'website',@day,0,@start,@end,NULL),
        (906,'BK-FFFF',1,901,901,@day,'13:00','13:30','completed',NULL,'website',@day,0,@start,@end,NULL);
      INSERT dbo.BookingServices VALUES (901,901,200,30),(901,902,25,10),(901,903,25,10),(901,904,50,10),(902,901,200,30),(902,902,NULL,NULL);
      ALTER TABLE dbo.BookingServices ADD Qty INT NOT NULL DEFAULT 1;
      ALTER TABLE dbo.Bookings ADD ConvertedInvID INT NULL, ConvertedInvType NVARCHAR(20) NULL, PublicCancelledAtUtc DATETIME2 NULL, PublicCancellationReasonCode NVARCHAR(64) NULL, PublicCancellationReasonText NVARCHAR(250) NULL, PublicCancellationSource NVARCHAR(40) NULL, PublicCancellationRequestID BIGINT NULL, UpdatedAt DATETIME2 NULL, CancelReason NVARCHAR(500) NULL;
      CREATE TABLE dbo.TblPublicBookingCancelRequest(CancelRequestID BIGINT IDENTITY PRIMARY KEY,IdempotencyKey NVARCHAR(128) NOT NULL UNIQUE,RequestFingerprint CHAR(64) NOT NULL,BookingCode NVARCHAR(32) NOT NULL,Status NVARCHAR(24) NOT NULL,ResponseJson NVARCHAR(MAX),LastErrorCode NVARCHAR(64),NotificationSent BIT NOT NULL DEFAULT 0,CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),CompletedAt DATETIME2);
      CREATE TABLE dbo.TblBookingSlotClaim(ClaimID BIGINT IDENTITY PRIMARY KEY,BookingID INT,EmpID INT,BranchID INT,AbsoluteSlotStartUtc DATETIME2,ClaimType NVARCHAR(16),HoldToken NVARCHAR(100),ExpiresAtUtc DATETIME2,OwnerKey NVARCHAR(120));
      CREATE TABLE dbo.BookingOfferRedemption(BookingID INT,TenantId UNIQUEIDENTIFIER,OfferID INT,ClientID INT,DiscountAmount DECIMAL(10,2),GiftProID INT,CreatedByUserID INT);
      CREATE TABLE dbo.TblBookingCashierHandoff(HandoffID INT IDENTITY PRIMARY KEY,BookingID INT,BranchID INT,EmpID INT,TenantId NVARCHAR(100),Status NVARCHAR(20),PayloadJson NVARCHAR(MAX));
      CREATE TABLE dbo.TblBookingAddonTransferRequest(BookingID INT);
      IF OBJECT_ID(N'dbo.TblClientInventory',N'U') IS NULL CREATE TABLE dbo.TblClientInventory(UsedBookingID INT);
      IF COL_LENGTH(N'dbo.TblClientInventory',N'UsedBookingID') IS NULL ALTER TABLE dbo.TblClientInventory ADD UsedBookingID INT NULL;
      UPDATE dbo.Bookings SET AssignedEmpID=NULL WHERE BookingID IN(901,902,906);
      INSERT dbo.TblBookingSlotClaim(BookingID,EmpID,BranchID,AbsoluteSlotStartUtc,ClaimType) VALUES (901,901,1,@start,'BOOKING');
      INSERT dbo.BookingServices(BookingID,ProID,Price,DurationMinutes,Qty) VALUES (906,901,200,30,1);
      INSERT dbo.Bookings(BookingID,BookingCode,BranchID,ClientID,AssignedEmpID,BookingDate,StartTime,EndTime,Status,Source,PublicWorkDate,PublicDayOffset,AbsoluteStartUtc,AbsoluteEndUtc,ConvertedInvID,ConvertedInvType) VALUES
      (907,'BK-PAAD',1,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,500,'service'),
      (908,'BK-BENEFAT',1,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (909,'BK-LATE',1,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,DATEADD(MINUTE,15,SYSUTCDATETIME()),DATEADD(MINUTE,45,SYSUTCDATETIME()),NULL,NULL),
      (910,'BK-REVERT',1,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (911,'BK-RACE',1,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (912,'BK-HAND',1,901,901,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (913,'BK-SEND',1,901,901,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (914,'BK-GAFT',1,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (915,'BK-BEST',1,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (916,'BK-SALE',3,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (917,'BK-STALE',1,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (918,'BK-DUAL',1,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (919,'BK-EXTRA',4,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL),
      (920,'BK-CAMP',3,901,NULL,@day,'13:00','13:30','confirmed','website',@day,0,@start,@end,NULL,NULL);
      INSERT dbo.BookingServices(BookingID,ProID,Price,DurationMinutes,Qty) VALUES (907,901,200,30,1),(908,901,200,30,1),(909,901,200,30,1),(910,901,200,30,1),(911,901,200,30,1);
      INSERT dbo.BookingOfferRedemption(BookingID) VALUES(908);
      INSERT dbo.BookingServices(BookingID,ProID,Price,DurationMinutes,Qty) VALUES (916,901,200,30,1),(917,901,200,30,1),(918,901,200,30,1),(919,901,200,30,1),(920,901,200,30,1);
      INSERT dbo.TblBookingSlotClaim(BookingID,EmpID,BranchID,AbsoluteSlotStartUtc,ClaimType) VALUES(910,901,1,@start,'BOOKING'),(911,901,1,@start,'BOOKING'),(918,901,1,@start,'BOOKING');
    `);
    // Match the actual Cairo clock to stored local fields. Explicit stale fixture below remains incoherent.
    const cairo=(d:Date)=>{const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d);const v=(k:string)=>p.find(x=>x.type===k)!.value;return {date:v('year')+'-'+v('month')+'-'+v('day'),time:v('hour')+':'+v('minute')};};
    for(const n of [901,902,903,904,905,906,907,908,909,910,911,912,913,914,915,916,917,918,919,920]){
      const start=new Date(Date.now()+(n===909?15*60000:n===920?2*86400000:86400000));start.setUTCSeconds(0,0);
      const end=new Date(start.getTime()+30*60000),a=cairo(start),b=cairo(end);
      await pool.request().input('id',mssql.Int,n).input('date',mssql.Date,a.date).input('start',mssql.NVarChar(5),a.time).input('end',mssql.NVarChar(5),b.time).input('absStart',mssql.DateTime2,start).input('absEnd',mssql.DateTime2,end).query('UPDATE dbo.Bookings SET BookingDate=@date,PublicWorkDate=@date,PublicDayOffset=0,StartTime=CONVERT(time,@start),EndTime=CONVERT(time,@end),AbsoluteStartUtc=@absStart,AbsoluteEndUtc=@absEnd WHERE BookingID=@id');
    }
    await pool.request().query("UPDATE dbo.Bookings SET StartTime=DATEADD(MINUTE,60,StartTime) WHERE BookingID=917;INSERT dbo.TblinvServHead(BranchID,ClientID,invDate,invType) SELECT BranchID,ClientID,BookingDate,N'مبيعات' FROM dbo.Bookings WHERE BookingID=916;");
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

 it('GET capability hints and signed POST share the default-off gate and exact eligibility policy',async()=>{
   const get=()=>GET(new NextRequest('https://fixture.example/api/public/cut-club/booking/upcoming',{headers:{authorization:'Bearer '+bff,'x-cut-club-session':sessionToken}}));
   process.env.CUT_CLUB_MEMBER_CANCELLATION_ENABLED='false';
   try{
      const off=await get();expect(off.status).toBe(200);const offBody=await off.json();expect(offBody.bookings.length).toBeGreaterThan(0);
      expect(offBody.bookings.every((b:{canCancel:boolean})=>!b.canCancel)).toBe(true);
      expect((await request(sessionToken,'BK-AAAA')).status).toBe(503);
   }finally{process.env.CUT_CLUB_MEMBER_CANCELLATION_ENABLED='true';}
   const on=await get();expect(on.status).toBe(200);const body=await on.json();
   const byCode=new Map<string,{canCancel:boolean;canReschedule:boolean;actionAvailability:{cancel:string;reschedule:string}}>(body.bookings.map((b:{code:string})=>[b.code,b]));
   expect(byCode.get('BK-AAAA')).toMatchObject({canCancel:true,canReschedule:false,actionAvailability:{cancel:'AVAILABLE',reschedule:'CONTACT_RECEPTION'}});
   expect(byCode.get('BK-CAMP')).toMatchObject({canCancel:true,actionAvailability:{cancel:'AVAILABLE'}});
   expect(byCode.get('BK-EXTRA')).toMatchObject({canCancel:false,actionAvailability:{cancel:'CONTACT_RECEPTION'}});
   expect((await request(sessionToken,'BK-EXTRA')).status).toBe(404);
   for(const code of ['BK-BBBB','BK-PAAD','BK-BENEFAT','BK-LATE','BK-SALE','BK-STALE'])expect(byCode.get(code)).toMatchObject({canCancel:false,actionAvailability:{cancel:'CONTACT_RECEPTION'}});
   expect(body.bookings.every((b:Record<string,unknown>)=>!('bookingId'in b)&&!('notes'in b))).toBe(true);
   // A cancelled duplicate is not in upcoming results but canonical POST rejects code ambiguity.
   await pool!.request().query("INSERT dbo.Bookings(BookingID,BookingCode,BranchID,ClientID,AssignedEmpID,BookingDate,StartTime,EndTime,Status,Source,PublicWorkDate,PublicDayOffset,AbsoluteStartUtc,AbsoluteEndUtc) SELECT 950,BookingCode,BranchID,ClientID,AssignedEmpID,BookingDate,StartTime,EndTime,'cancelled',Source,PublicWorkDate,PublicDayOffset,AbsoluteStartUtc,AbsoluteEndUtc FROM dbo.Bookings WHERE BookingID=901");
   try{
     const r=await get();expect(r.status).toBe(200);const duplicateBody=await r.json();
     const rows=duplicateBody.bookings as Array<{code:string;canCancel:boolean;actionAvailability:{cancel:string}}>;
     expect(rows.filter(b=>b.code==='BK-AAAA')).toHaveLength(1);
     expect(rows.find(b=>b.code==='BK-AAAA')).toMatchObject({canCancel:false,actionAvailability:{cancel:'CONTACT_RECEPTION'}});
     expect(rows.find(b=>b.code==='BK-DUAL')).toMatchObject({canCancel:true,actionAvailability:{cancel:'AVAILABLE'}});
     expect((await request(sessionToken,'BK-AAAA')).status).toBe(404);
   }finally{await pool!.request().query('DELETE dbo.Bookings WHERE BookingID=950');}

   expect((await pool!.request().query('SELECT COUNT(*) AS n FROM dbo.TblPublicBookingCancelRequest')).recordset[0].n).toBe(0);
 });
 it('canonical branch code, missing mapping or foreign duplicate cannot advertise or cancel',async()=>{
   const get=()=>GET(new NextRequest('https://fixture.example/api/public/cut-club/booking/upcoming',{headers:{authorization:'Bearer '+bff,'x-cut-club-session':sessionToken}}));
   const result=async(code:string)=>{const r=await get();expect(r.status).toBe(200);return (await r.json()).bookings.find((b:{code:string})=>b.code===code);};
   await pool!.request().query("UPDATE dbo.TblBranch SET BranchCode=N'WRONG' WHERE BranchID=1");
   try{expect(await result('BK-AAAA')).toMatchObject({canCancel:false});expect((await request(sessionToken,'BK-AAAA')).status).toBe(404);expect(await result('BK-CAMP')).toMatchObject({canCancel:true});}
   finally{await pool!.request().query("UPDATE dbo.TblBranch SET BranchCode=N'GLEEM' WHERE BranchID=1");}
   await pool!.request().query("INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('513d433e-f36b-1410-8820-009ec495c7e2',1,'active')");
   try{expect(await result('BK-AAAA')).toMatchObject({canCancel:false});expect((await request(sessionToken,'BK-AAAA')).status).toBe(404);}
   finally{await pool!.request().query("DELETE dbo.Location WHERE TenantId='513d433e-f36b-1410-8820-009ec495c7e2' AND LegacyBranchId=1");}
   await pool!.request().query("DELETE dbo.Location WHERE LegacyBranchId=3");
   try{expect(await result('BK-CAMP')).toBeUndefined();expect((await request(sessionToken,'BK-CAMP')).status).toBe(404);}
   finally{await pool!.request().query("INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('413d433e-f36b-1410-8820-009ec495c7e1',3,'active')");}
   expect((await pool!.request().query("SELECT COUNT(*) n FROM dbo.TblPublicBookingCancelRequest")).recordset[0].n).toBe(0);
 });
 it('fails closed on installed schema width mismatch without runtime DDL',async()=>{
   await pool!.request().query('ALTER TABLE dbo.TblPublicBookingCancelRequest ALTER COLUMN Status NVARCHAR(20) NOT NULL');
   try {const r=await request(sessionToken,'BK-AAAA');expect(r.status).toBe(409);expect(await r.json()).toMatchObject({code:'BOOKING_CANCELLATION_REQUIRES_STAFF'});}
   finally {await pool!.request().query('ALTER TABLE dbo.TblPublicBookingCancelRequest ALTER COLUMN Status NVARCHAR(24) NOT NULL');}
   expect((await pool!.request().query('SELECT COUNT(*) AS n FROM dbo.TblPublicBookingCancelRequest')).recordset[0].n).toBe(0);
 });
 it('rejects other member/tenant and guarded incomplete/terminal bookings without mutation',async()=>{
   for(const code of ['BK-CCCC','BK-DDDD','BK-EEEE']) expect((await request(sessionToken,code)).status).toBe(404);
   expect((await request(sessionToken,'BK-BBBB')).status).toBe(409);
   expect((await request(sessionToken,'BK-FFFF')).status).toBe(409);
   for(const [code,error] of [['BK-PAAD','BOOKING_HAS_PAYMENT'],['BK-BENEFAT','BOOKING_CANCELLATION_REQUIRES_STAFF'],['BK-LATE','BOOKING_CANCELLATION_WINDOW_CLOSED'],['BK-SALE','BOOKING_HAS_PAYMENT'],['BK-STALE','BOOKING_CANCELLATION_REQUIRES_STAFF']]){const res=await request(sessionToken,code);expect(res.status,code).toBe(409);expect(await res.json(),code).toMatchObject({code:error});}
   const rows=await pool!.request().query("SELECT COUNT(*) AS n FROM dbo.Bookings WHERE Status='cancelled'");
   expect(rows.recordset[0].n).toBe(0);
 });
 it('commits one signed cancellation, real claim release and durable audit; repeated requests do not duplicate',async()=>{
   const id=randomUUID();
   const res=await request(sessionToken,'BK-AAAA',id); expect(res.status).toBe(200); expect(await res.json()).toMatchObject({ok:true,cancellation:{code:'BK-AAAA',status:'cancelled'}});
   const again=await request(sessionToken,'BK-AAAA',id);expect(again.status).toBe(200);expect(await again.json()).toMatchObject({cancellation:{idempotentReplay:true}});
   const result=await pool!.request().query("SELECT Status,PublicCancellationReasonCode,PublicCancellationRequestID FROM dbo.Bookings WHERE BookingID=901;SELECT COUNT(*) AS n FROM dbo.TblBookingSlotClaim WHERE BookingID=901;SELECT COUNT(*) AS n FROM dbo.TblPublicBookingCancelRequest WHERE BookingCode='BK-AAAA' AND Status='COMPLETED'");
   const sets=result.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0]).toMatchObject({Status:'cancelled',PublicCancellationReasonCode:'customer_changed_plans'});expect(sets[0][0].PublicCancellationRequestID).toBeTruthy();expect(sets[1][0].n).toBe(0);expect(sets[2][0].n).toBe(1);expect(notification).not.toHaveBeenCalled();
   expect((await request(sessionToken,'BK-CAMP')).status).toBe(200);
   expect((await pool!.request().query("SELECT Status FROM dbo.Bookings WHERE BookingID=920")).recordset[0].Status).toBe('cancelled');
 });
 it('rejects stale idempotency replay after explicit staff restore without recancelling',async()=>{
   const id=randomUUID();const first=await request(sessionToken,'BK-RACE',id);expect(first.status).toBe(200);
   await pool!.request().query("UPDATE dbo.Bookings SET Status='confirmed',CancelledAt=NULL WHERE BookingID=911");
   const again=await request(sessionToken,'BK-RACE',id);expect(again.status).toBe(409);expect(await again.json()).toMatchObject({code:'BOOKING_CANCELLATION_REQUIRES_STAFF'});
   const replacement=await request(sessionToken,'BK-RACE');expect(replacement.status).toBe(409);
   expect((await pool!.request().query('SELECT Status FROM dbo.Bookings WHERE BookingID=911')).recordset[0].Status).toBe('confirmed');
 });
 it('rolls back booking, audit and slot release together on a synthetic SQL failure',async()=>{
   await pool!.request().query("CREATE TRIGGER dbo.FixtureCancelFailure ON dbo.TblBookingSlotClaim AFTER DELETE AS BEGIN IF EXISTS(SELECT 1 FROM deleted WHERE BookingID=910) THROW 51001,'fixture rollback',1; END");
   try {const response=await request(sessionToken,'BK-REVERT');expect(response.status).toBe(503);}
   finally{await pool!.request().query("DROP TRIGGER dbo.FixtureCancelFailure");}
   const r=await pool!.request().query("SELECT Status,PublicCancellationRequestID FROM dbo.Bookings WHERE BookingID=910;SELECT COUNT(*) AS n FROM dbo.TblBookingSlotClaim WHERE BookingID=910;SELECT COUNT(*) AS n FROM dbo.TblPublicBookingCancelRequest WHERE BookingCode='BK-REVERT' AND Status='COMPLETED';SELECT COUNT(*) AS n FROM dbo.TblPublicBookingCancelRequest WHERE BookingCode='BK-REVERT' AND Status='FAILED'");
   const sets=r.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0]).toMatchObject({Status:'confirmed',PublicCancellationRequestID:null});expect(sets[1][0].n).toBe(1);expect(sets[2][0].n).toBe(0);expect(sets[3][0].n).toBe(1);
 });
 it('concurrent signed requests cannot produce multiple cancellation effects',async()=>{
   const id=randomUUID();const responses=await Promise.all([request(sessionToken,'BK-DUAL',id),request(sessionToken,'BK-DUAL',id)]);
   expect(responses.some(r=>r.status===200)).toBe(true);
   expect((await request(sessionToken,'BK-DUAL',id)).status).toBe(200);
   const r=await pool!.request().query("SELECT Status,PublicCancellationRequestID FROM dbo.Bookings WHERE BookingID=918;SELECT COUNT(*) AS n FROM dbo.TblBookingSlotClaim WHERE BookingID=918;SELECT COUNT(*) AS n FROM dbo.TblPublicBookingCancelRequest WHERE BookingCode='BK-DUAL' AND Status='COMPLETED'");
   const sets=r.recordsets as Array<Array<Record<string,unknown>>>;expect(sets[0][0].Status).toBe('cancelled');expect(sets[1][0].n).toBe(0);expect(sets[2][0].n).toBe(1);
 });
 it('final cashier handoff insert cannot cross a concurrent terminal transition',async()=>{
   const tx=new mssql.Transaction(pool!);await tx.begin();
   await new mssql.Request(tx).query("UPDATE dbo.Bookings SET Status='cancelled' WHERE BookingID=912");
   const pending=insertCurrentBookingHandoff({bookingId:912,branchId:1,empId:901,tenantId:tenant,queueClientId:901,payloadJson:'{}'});
   await new Promise(resolve=>setTimeout(resolve,50));
   await tx.commit();
   expect(await pending).toBeNull();
   expect(await insertCurrentBookingHandoff({bookingId:913,branchId:1,empId:901,tenantId:tenant,queueClientId:901,payloadJson:'{}'})).toBeGreaterThan(0);
   const r=await pool!.request().query("SELECT BookingID FROM dbo.TblBookingCashierHandoff WHERE BookingID IN (912,913)");
   expect(r.recordset.map(x=>x.BookingID)).toEqual([913]);
 });
 it('POS benefit ledger cannot attach to a booking after a concurrent terminal transition',async()=>{
   const tx=new mssql.Transaction(pool!);await tx.begin();
   await new mssql.Request(tx).query("UPDATE dbo.Bookings SET Status='cancelled' WHERE BookingID=914");
   const offer={kind:'DISCOUNT' as const,offerId:100,proId:901,nameAr:'fixture',amount:10,percent:10};
   const pending=recordCurrentBookingOfferRedemptions({bookingId:914,tenantId:tenant,clientId:901},[offer]);
   await new Promise(resolve=>setTimeout(resolve,50));await tx.commit();
   expect(await pending).toBe(false);
   expect(await recordCurrentBookingOfferRedemptions({bookingId:915,tenantId:tenant,clientId:901},[offer])).toBe(true);
   expect(await recordCurrentBookingOfferRedemptions({bookingId:915,tenantId:tenant,clientId:901},[offer])).toBe(true);
   const r=await pool!.request().query("SELECT BookingID FROM dbo.BookingOfferRedemption WHERE BookingID IN (914,915)");
   expect(r.recordset.map(x=>x.BookingID)).toEqual([915]);
 });
 it('stale ordinary staff transition cannot resurrect a customer cancellation',async()=>{
   expect(await compareAndSetStaffBookingStatus({bookingId:901,branchId:1,expectedStatus:'confirmed',nextStatus:'in_service'})).toBe(false);
   expect(await compareAndSetStaffBookingStatus({bookingId:901,branchId:1,expectedStatus:'cancelled',nextStatus:'in_service'})).toBe(false);
   expect(await compareAndSetStaffBookingStatus({bookingId:913,branchId:1,expectedStatus:'confirmed',nextStatus:'arrived'})).toBe(true);
   const r=await pool!.request().query('SELECT Status,PublicCancellationRequestID FROM dbo.Bookings WHERE BookingID IN (901,913) ORDER BY BookingID');
   expect(r.recordset[0].Status).toBe('cancelled');expect(r.recordset[0].PublicCancellationRequestID).toBeTruthy();expect(r.recordset[1].Status).toBe('arrived');
 });
 it('revoked session cannot cancel',async()=>{await logoutCutClubSession(sessionToken);expect((await request(sessionToken,'BK-BBBB')).status).toBe(404);});
});
