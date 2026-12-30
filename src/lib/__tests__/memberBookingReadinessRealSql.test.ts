import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {NextRequest,NextResponse} from 'next/server';
const managerAuth=vi.hoisted(()=>({requireAdmin:vi.fn(),requirePageAccess:vi.fn(),requireBranchReportAccess:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requireAdmin:managerAuth.requireAdmin,requirePageAccess:managerAuth.requirePageAccess,isAuthResult:(v:unknown)=>typeof v==='object'&&v!==null&&(v as {ok?:boolean}).ok===true}));
vi.mock('@/lib/branch/context',()=>({requireBranchReportAccess:managerAuth.requireBranchReportAccess,isActiveBranchContext:(v:unknown)=>typeof v==='object'&&v!==null&&typeof (v as {branchId?:number}).branchId==='number'}));
import mssql from 'mssql';
const enabled=process.env.CI==='true'&&process.env.CUT_CLUB_EPHEMERAL_SQL==='1'&&process.env.CUT_CLUB_EPHEMERAL_HOST==='127.0.0.1';
let pool:mssql.ConnectionPool|null=null;let approved=false,poolCalls=0;
let target:'local'|'cloud'='local',configDb='last132_agent';
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default,getCurrentDbTarget:()=>target,getDbConnectionInfo:()=>({target,local:{database:configDb}}),getPool:async()=>{poolCalls++;if(!approved||!pool||target!=='local')throw Error('ISOLATED_POOL_REQUIRED');return pool;}}));
import {GET} from '@/app/api/internal/member-booking/readiness/route';
import {GET as managerGET} from '@/app/api/admin/reports/booking-claims-reconciliation/route';
import {businessDateTimeToEpochMs,shiftBusinessDate} from '@/lib/booking/domain/BusinessDate';
import {getCairoBusinessDate} from '@/lib/businessDate';
import {classifyProxyAuth} from '@/lib/proxyPublicRoutes';
import {proxy} from '@/proxy';
import {GET as factsGET} from '@/app/api/internal/member-booking/reschedule-schema-facts/route';
import {MEMBER_MOVE_FACT_KEYS} from '@/lib/booking/memberRescheduleInstalledSchema';
import {GET as rescheduleGET} from '@/app/api/internal/member-booking/reschedule-readiness/route';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const key='fixture-only-member-readiness-bff-01234567890123456789';
const request=(auth='Bearer '+key,query='')=>GET(new NextRequest('https://fixture.example/api/internal/member-booking/readiness'+query,{headers:{authorization:auth}}));
const read=async()=>{const r=await request();expect(r.status).toBe(200);expect(r.headers.get('Cache-Control')).toContain('no-store');return r.json();};
describe.skipIf(!enabled)('signed in-process readiness, genuine disposable SQL metadata/config only',()=>{
 beforeAll(async()=>{
   const password=process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
   if(!password||process.env.DB_SERVER||process.env.CLOUD_DB_SERVER)throw Error('UNSAFE_SQL_FIXTURE_ENV');
   pool=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true}}).connect();
   const proof=await pool.request().query('SELECT DB_NAME() db,SUSER_SNAME() login');
   if(proof.recordset[0]?.db!=='last132_agent'||proof.recordset[0]?.login!=='drvo_agent')throw Error('UNSAFE_DB_IDENTITY');
   approved=true;
   process.env.LOCAL_DB_NAME='last132_agent';process.env.LOCAL_DB_USER='drvo_agent';
   process.env.CUT_CLUB_MEMBER_WALLET_ENABLED='true';process.env.CUT_CLUB_AUTH_TENANT_ID=tenant;
   process.env.CUT_CLUB_AUTH_TENANT_CODE='CUT_SALON_TEST';process.env.CUT_CLUB_BFF_SHARED_KEY=key;
   process.env.CUT_CLUB_MEMBER_CANCELLATION_ENABLED='false';process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='false';process.env.BOOKING_V2_SLOT_CLAIMS_MODE='enforce';
   await pool.request().query(`
     CREATE TABLE dbo.TblBranch(BranchID INT PRIMARY KEY,BranchCode NVARCHAR(32) NOT NULL,IsActive BIT NOT NULL);
     CREATE TABLE dbo.Location(LocationId UNIQUEIDENTIFIER PRIMARY KEY DEFAULT NEWID(),TenantId UNIQUEIDENTIFIER,LegacyBranchId INT,Status NVARCHAR(16));
     CREATE TABLE dbo.Bookings(BookingID INT PRIMARY KEY,BookingCode NVARCHAR(32),BranchID INT,ClientID INT,AssignedEmpID INT,
       BookingDate DATE,StartTime TIME,EndTime TIME,Status NVARCHAR(24),Notes NVARCHAR(500),Source NVARCHAR(30),PublicWorkDate DATE,
       PublicDayOffset TINYINT,AbsoluteStartUtc DATETIME2,AbsoluteEndUtc DATETIME2,CancelledAt DATETIME2,
       ConvertedInvID INT,ConvertedInvType NVARCHAR(20),PublicCancelledAtUtc DATETIME2,PublicCancellationReasonCode NVARCHAR(64),
       PublicCancellationReasonText NVARCHAR(250),PublicCancellationSource NVARCHAR(40),PublicCancellationRequestID BIGINT,UpdatedAt DATETIME2,CancelReason NVARCHAR(500));
     CREATE TABLE dbo.BookingServices(BookingID INT,Price DECIMAL(12,2),Qty INT);
     IF COL_LENGTH(N'dbo.TblClientInventory',N'UsedBookingID') IS NULL ALTER TABLE dbo.TblClientInventory ADD UsedBookingID INT NULL;
     CREATE TABLE dbo.BookingOfferRedemption(BookingID INT);
     CREATE TABLE dbo.TblBookingCashierHandoff(BookingID INT);
     CREATE TABLE dbo.TblBookingAddonTransferRequest(BookingID INT);
     CREATE TABLE dbo.TblinvServHead(BranchID INT,ClientID INT,invDate DATE,invType NVARCHAR(20));
     CREATE TABLE dbo.TblBookingSlotClaim(ClaimID BIGINT IDENTITY PRIMARY KEY,BookingID INT,EmpID INT,BranchID INT,AbsoluteSlotStartUtc DATETIME2,
       ClaimType NVARCHAR(16),HoldToken NVARCHAR(100),ExpiresAtUtc DATETIME2);
     CREATE TABLE dbo.TblPublicBookingCancelRequest(CancelRequestID BIGINT IDENTITY PRIMARY KEY,IdempotencyKey NVARCHAR(128) NOT NULL UNIQUE,
       RequestFingerprint CHAR(64) NOT NULL,BookingCode NVARCHAR(32) NOT NULL,Status NVARCHAR(24) NOT NULL,ResponseJson NVARCHAR(MAX),LastErrorCode NVARCHAR(64),
       NotificationSent BIT NOT NULL DEFAULT 0,CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),CompletedAt DATETIME2);
     CREATE TABLE dbo.SaaSPlan(PlanCode NVARCHAR(32) PRIMARY KEY,DisplayName NVARCHAR(64),IsPublic BIT,IsActive BIT,SortOrder INT,MaxBranches INT,MaxUsers INT,TrialDays INT,PastDueGraceDays INT);
     CREATE TABLE dbo.TenantSubscription(TenantId UNIQUEIDENTIFIER PRIMARY KEY,PlanCode NVARCHAR(32),Status NVARCHAR(16),Origin NVARCHAR(16),
       TrialStartedAt DATETIME2,TrialEndsAt DATETIME2,CurrentPeriodEndsAt DATETIME2,PastDueSince DATETIME2,SuspendedAt DATETIME2,CancelledAt DATETIME2,Revision INT);
     CREATE TABLE dbo.TenantAppEntitlement(TenantId UNIQUEIDENTIFIER,AppCode NVARCHAR(32),Status NVARCHAR(16),Source NVARCHAR(16),InstalledAt DATETIME2,DisabledAt DATETIME2,PRIMARY KEY(TenantId,AppCode));
     INSERT dbo.TblBranch VALUES(1,N'GLEEM',1),(3,N'CAMP_CAESAR',1),(4,N'EXTRA',1);
     INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('413d433e-f36b-1410-8820-009ec495c7e1',1,N'active'),('413d433e-f36b-1410-8820-009ec495c7e1',3,N'active');
     INSERT dbo.SaaSPlan VALUES(N'fixture',N'fixture',0,1,1,NULL,NULL,14,3);
     INSERT dbo.TenantSubscription(TenantId,PlanCode,Status,Origin,Revision) VALUES('413d433e-f36b-1410-8820-009ec495c7e1',N'fixture',N'active',N'manual',1);
     INSERT dbo.TenantAppEntitlement VALUES('413d433e-f36b-1410-8820-009ec495c7e1',N'booking',N'installed',N'manual',SYSUTCDATETIME(),NULL);
   `);
 });
 afterAll(async()=>{if(pool){await pool.close();pool=null;}});
 it('authenticates exact shared key, rejects selectors and never touches cloud',async()=>{
   const before=poolCalls;expect((await request('Bearer wrong')).status).toBe(401);expect((await request(undefined,'?tenantId=other')).status).toBe(400);
   target='cloud';try{expect(await read()).toMatchObject({localTarget:false,cancellationActivationReady:false});}finally{target='local';}
   expect(poolCalls).toBe(before);
 });
 it('proves actual database and principal; wrong configuration fails closed',async()=>{
   configDb='fixture-other-db';process.env.LOCAL_DB_NAME=configDb;
   try{expect(await read()).toMatchObject({localTarget:true,localSqlServer:true,databaseIdentityMatches:false,cancellationActivationReady:false,cancellationSchemaReady:false});}
   finally{configDb='last132_agent';process.env.LOCAL_DB_NAME=configDb;}
   process.env.LOCAL_DB_USER='fixture-other-login';
   try{expect(await read()).toMatchObject({databaseIdentityMatches:true,principalIdentityMatches:false,cancellationActivationReady:false});}
   finally{process.env.LOCAL_DB_USER='drvo_agent';}
 });
 it('proves configured mapping, entitlement and installed schema while flag off; returns no raw values or writes',async()=>{
   const before=poolCalls;const b=await read();expect(poolCalls-before).toBe(1);
   expect(b).toMatchObject({ok:true,version:1,localTarget:true,localSqlServer:true,databaseIdentityMatches:true,principalIdentityMatches:true,metadataVisible:true,
     cutAuthConfigured:true,memberSessionSchemaReady:true,cutTenantMapped:true,cutCanonicalBranches:true,cutGleemMapped:true,cutCampMapped:true,cutCanonicalMappingsUnique:true,cutNoUnexpectedActiveMappings:true,cutCanonicalPairVerified:true,bookingEntitled:true,cancellationEnabled:false,cancellationSchemaReady:true,cancellationActivationReady:true,cancellationActiveReady:false,
     rescheduleEnabled:false,slotClaimsEnforced:true,rescheduleSchemaReady:false,rescheduleActivationReady:false,rescheduleActiveReady:false});
   expect(Object.entries(b).every(([k,v])=>k==='version'?v===1:typeof v==='boolean')).toBe(true);
   for(const sensitive of [tenant,key,'last132_agent','drvo_agent','CUT_SALON_TEST'])expect(JSON.stringify(b)).not.toContain(sensitive);
   process.env.CUT_CLUB_MEMBER_CANCELLATION_ENABLED='true';process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='true';
   try{expect(await read()).toMatchObject({cancellationEnabled:true,cancellationActiveReady:true,rescheduleEnabled:true,rescheduleActiveReady:false});}
   finally{process.env.CUT_CLUB_MEMBER_CANCELLATION_ENABLED='false';process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED='false';}
   for(const table of ['Bookings','TblPublicBookingCancelRequest','TblBookingSlotClaim']){
     const rows=await pool!.request().query('SELECT COUNT(*) AS n FROM dbo.'+table);expect(rows.recordset[0].n).toBe(0);
   }
 });
 it('signed member schema missing table or required field makes activation unavailable without repair',async()=>{
   await pool!.request().query("EXEC sp_rename N'dbo.CutClubCustomerSession',N'CutClubCustomerSessionFixture'");
   try{expect(await read()).toMatchObject({cutAuthConfigured:true,memberSessionSchemaReady:false,cancellationActivationReady:false});expect((await pool!.request().query("SELECT OBJECT_ID(N'dbo.CutClubCustomerSession',N'U') id")).recordset[0].id).toBeNull();}
   finally{await pool!.request().query("EXEC sp_rename N'dbo.CutClubCustomerSessionFixture',N'CutClubCustomerSession'");}
   await pool!.request().query("EXEC sp_rename N'dbo.CutClubCustomerSession.CreatedAtUtc',N'CreatedAtFixture',N'COLUMN'");
   try{expect(await read()).toMatchObject({memberSessionSchemaReady:false,cancellationActivationReady:false});expect((await pool!.request().query("SELECT COL_LENGTH(N'dbo.CutClubCustomerSession',N'CreatedAtUtc') n")).recordset[0].n).toBeNull();}
   finally{await pool!.request().query("EXEC sp_rename N'dbo.CutClubCustomerSession.CreatedAtFixture',N'CreatedAtUtc',N'COLUMN'");}
   expect(await read()).toMatchObject({memberSessionSchemaReady:true,cancellationActivationReady:true});
 });
 it('rejects wrong tenant, foreign duplicate and extra active branch in CUT-only proof',async()=>{
   process.env.CUT_CLUB_AUTH_TENANT_ID='513d433e-f36b-1410-8820-009ec495c7e2';
   try{expect(await read()).toMatchObject({cutTenantMapped:false,cutCanonicalBranches:false,cutCanonicalPairVerified:false,cancellationActivationReady:false});}finally{process.env.CUT_CLUB_AUTH_TENANT_ID=tenant;}
   await pool!.request().query("INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('513d433e-f36b-1410-8820-009ec495c7e2',1,N'active')");
   try{expect(await read()).toMatchObject({cutTenantMapped:false,cutCanonicalBranches:false,cancellationActivationReady:false});}finally{await pool!.request().query("DELETE dbo.Location WHERE TenantId='513d433e-f36b-1410-8820-009ec495c7e2' AND LegacyBranchId=1");}
   await pool!.request().query("INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('413d433e-f36b-1410-8820-009ec495c7e1',4,N'active')");
   try{expect(await read()).toMatchObject({cutTenantMapped:true,cutCanonicalBranches:false,cutGleemMapped:true,cutCampMapped:true,cutCanonicalMappingsUnique:true,cutNoUnexpectedActiveMappings:false,cutCanonicalPairVerified:true,cancellationActivationReady:true});}finally{await pool!.request().query("DELETE dbo.Location WHERE LegacyBranchId=4");}
 });
 it('diagnoses exact branch code, missing mapping and null extra independently',async()=>{
   await pool!.request().query("UPDATE dbo.TblBranch SET BranchCode=N'WRONG' WHERE BranchID=3");
   try{expect(await read()).toMatchObject({cutGleemMapped:true,cutCampMapped:false,cutCanonicalMappingsUnique:true,cutCanonicalPairVerified:false,cancellationActivationReady:false});}
   finally{await pool!.request().query("UPDATE dbo.TblBranch SET BranchCode=N'CAMP_CAESAR' WHERE BranchID=3");}
   await pool!.request().query("DELETE dbo.Location WHERE LegacyBranchId=3");
   try{expect(await read()).toMatchObject({cutGleemMapped:true,cutCampMapped:false,cutCanonicalMappingsUnique:false,cutCanonicalPairVerified:false,cancellationActivationReady:false});}
   finally{await pool!.request().query("INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('413d433e-f36b-1410-8820-009ec495c7e1',3,'active')");}
   await pool!.request().query("INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('413d433e-f36b-1410-8820-009ec495c7e1',NULL,'active')");
   try{expect(await read()).toMatchObject({cutCanonicalBranches:false,cutNoUnexpectedActiveMappings:false,cutCanonicalPairVerified:true,cancellationActivationReady:true});}
   finally{await pool!.request().query("DELETE dbo.Location WHERE LegacyBranchId IS NULL");}
 });
 it('rejects mapping, entitlement and installed metadata drift without repairing it',async()=>{
   process.env.CUT_CLUB_AUTH_TENANT_CODE='WRONG_FIXTURE';
   try{expect(await read()).toMatchObject({cutTenantMapped:false,bookingEntitled:false,cancellationActivationReady:false});}
   finally{process.env.CUT_CLUB_AUTH_TENANT_CODE='CUT_SALON_TEST';}
   await pool!.request().query("UPDATE dbo.TenantAppEntitlement SET Status='disabled'");
   try{expect(await read()).toMatchObject({cutTenantMapped:true,bookingEntitled:false,cancellationActivationReady:false});}
   finally{await pool!.request().query("UPDATE dbo.TenantAppEntitlement SET Status='installed'");}
   await pool!.request().query("ALTER TABLE dbo.TblPublicBookingCancelRequest ALTER COLUMN Status NVARCHAR(20) NOT NULL");
   try{expect(await read()).toMatchObject({cancellationSchemaReady:false,cancellationActivationReady:false});expect((await pool!.request().query("SELECT COL_LENGTH('dbo.TblPublicBookingCancelRequest','Status') n")).recordset[0].n).toBe(40);}
   finally{await pool!.request().query("ALTER TABLE dbo.TblPublicBookingCancelRequest ALTER COLUMN Status NVARCHAR(24) NOT NULL");}
 });

 it('new signed reschedule metadata uses the real local fixture pool and refuses missing move schema without repair or writes',async()=>{
   const call=(auth='Bearer '+key,query='')=>rescheduleGET(new NextRequest('https://fixture.example/api/internal/member-booking/reschedule-readiness'+query,{headers:{authorization:auth}}));
   const before=poolCalls;
   expect((await call('Bearer wrong')).status).toBe(401);expect((await call(undefined,'?branchId=4')).status).toBe(400);expect(poolCalls).toBe(before);
   const beforeMeta=await pool!.request().query("SELECT COL_LENGTH(N'dbo.BookingServices',N'BookingServiceID') AS missingColumn, OBJECT_ID(N'dbo.TblPublicBookingRescheduleRequest',N'U') AS missingTable, (SELECT COUNT(*) FROM dbo.Bookings) AS bookings, (SELECT COUNT(*) FROM dbo.TblBookingSlotClaim) AS claims");
   expect(beforeMeta.recordset[0].missingColumn).toBeNull();
   const response=await call();expect(response.status).toBe(200);expect(response.headers.get('Cache-Control')).toContain('no-store');
   const b=await response.json();expect(poolCalls-before).toBe(1);
   expect(b).toMatchObject({localTarget:true,localSqlServer:true,databaseIdentityMatches:true,principalIdentityMatches:true,metadataVisible:true,cutCanonicalPairVerified:true,bookingEntitled:true,memberSessionSchemaReady:true,rescheduleSchemaReady:false,rescheduleActiveReady:false,rescheduleActivationReady:false});
   expect(Object.entries(b).every(([k,v])=>k==='version'?v===1:typeof v==='boolean')).toBe(true);
   for(const sensitive of [tenant,key,'last132_agent','drvo_agent','CUT_SALON_TEST'])expect(JSON.stringify(b)).not.toContain(sensitive);
   const afterMeta=await pool!.request().query("SELECT COL_LENGTH(N'dbo.BookingServices',N'BookingServiceID') AS missingColumn, OBJECT_ID(N'dbo.TblPublicBookingRescheduleRequest',N'U') AS missingTable, (SELECT COUNT(*) FROM dbo.Bookings) AS bookings, (SELECT COUNT(*) FROM dbo.TblBookingSlotClaim) AS claims");
   expect(afterMeta.recordset).toEqual(beforeMeta.recordset);
   const facts=await(await factsGET(new NextRequest('https://fixture.example/api/internal/member-booking/reschedule-schema-facts',{headers:{authorization:'Bearer '+key}}))).json();
   expect(facts).toMatchObject({metadataProbeComplete:true,rescheduleSchemaReady:false,bookingLineColumnsReady:false,slotClaimUniqueIndexReady:false});
 });

 it('proves complete installed move metadata with the same real local pool while both reschedule activation flags stay off',async()=>{
   // Disposable SQL only. These definitions mirror the #936 locked-source fixture.
   await pool!.request().query(`
      ALTER TABLE dbo.TblBranch ADD PublicBookingEnabled BIT,LifecycleStatus NVARCHAR(30);
      ALTER TABLE dbo.Bookings ADD QueueTicketID INT NULL;
      ALTER TABLE dbo.BookingServices ADD BookingServiceID INT NULL,ProID INT NULL,EmpID INT NULL,DurationMinutes INT NULL;
      ALTER TABLE dbo.TblBookingAddonTransferRequest ADD RequestID INT,StartAtUtc DATETIME2,EndAtUtc DATETIME2,AssignedEmpID INT,Status NVARCHAR(20);
      ALTER TABLE dbo.TblBookingSlotClaim ADD OwnerKey NVARCHAR(120),CreatedAtUtc DATETIME2;
      CREATE UNIQUE INDEX UX_RescheduleFixture_Claim ON dbo.TblBookingSlotClaim(EmpID,AbsoluteSlotStartUtc);
      CREATE TABLE dbo.QueueBookingSettings(BranchID INT,SalonName NVARCHAR(50),Timezone NVARCHAR(50),Currency NVARCHAR(10),BookingEnabled BIT,AllowSpecificBarber BIT,AllowNearestBarber BIT,DefaultMode NVARCHAR(30),SlotIntervalMinutes INT,MaxBookingDaysAhead INT,MinNoticeMinutes INT,DefaultServiceDurationMinutes INT,DefaultServiceMinutes INT);
      CREATE TABLE dbo.TblEmp(EmpID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER,EmpName NVARCHAR(80),Job NVARCHAR(50),isActive BIT,EmploymentType NVARCHAR(40),IsAttendanceExempt BIT,DefaultCheckInTime TIME,DefaultCheckOutTime TIME);
      CREATE TABLE dbo.TblEmpBranchAssignment(EmpID INT,BranchID INT,IsActive BIT,CanReceiveBookings BIT,EffectiveFrom DATE,EffectiveTo DATE NULL);
      CREATE TABLE dbo.TblPro(ProID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER,ProName NVARCHAR(80),ProNameAr NVARCHAR(80),SPrice1 DECIMAL(12,2),DurationMinutes INT,isDeleted BIT,ProType NVARCHAR(20),CatID INT);
      CREATE TABLE dbo.TblCat(CatID INT,TenantId UNIQUEIDENTIFIER,CatName NVARCHAR(80),CatType NVARCHAR(20));
      CREATE TABLE dbo.TblEmpBranchWorkSchedule(ScheduleID INT IDENTITY PRIMARY KEY,EmpID INT,BranchID INT,DayOfWeek TINYINT,IsWorking BIT,StartTime TIME,EndTime TIME,IsActive BIT,EffectiveFrom DATE,EffectiveTo DATE NULL);
      CREATE TABLE dbo.TblEmpTemporaryBranchTransfer(EmpID INT,FromBranchID INT,ToBranchID INT,WorkDate DATE,IsActive BIT,StartTime TIME,EndTime TIME);
      CREATE TABLE dbo.TblEmpScheduleOverrides(OverrideID INT,EmpID INT,OverrideDate DATE,Type NVARCHAR(30),StartTime TIME,EndTime TIME,Reason NVARCHAR(100),IsActive BIT,CreatedAt DATETIME2,CreatedBy NVARCHAR(50));
      CREATE TABLE dbo.TblEmpAttendance(EmpID INT,WorkDate DATE,Status NVARCHAR(20),CheckInTime TIME,CheckOutTime TIME,ScheduledStartTime TIME,ScheduledEndTime TIME);
      CREATE TABLE dbo.TblEmpDayOff(EmpID INT,OffDate DATE,IsDeleted BIT);
      CREATE TABLE dbo.TblEmpDailyAdjustment(AdjustmentID INT,BranchID INT,EmpID INT,BusinessDate DATE,AdjustmentType NVARCHAR(40),ReasonCode NVARCHAR(40),ReasonText NVARCHAR(100),Source NVARCHAR(40),CreatedBy INT,CreatedAt DATETIME2,Version INT,IsActive BIT,CancelledAt DATETIME2);
      CREATE TABLE dbo.TblEmpDailyAdjustmentWindow(AdjustmentWindowID INT,AdjustmentID INT,StartTime TIME,EndTime TIME,EndDayOffset INT,SortOrder INT);
      CREATE TABLE dbo.QueueTickets(QueueTicketID INT,TicketCode NVARCHAR(32),TicketNumber INT,Status NVARCHAR(20),EmpID INT,ServiceStartedAt DATETIME2,EstimatedStartTime DATETIME2,QueueDate DATE,CreatedTime DATETIME2,DurationMinutes INT);
      CREATE TABLE dbo.TblBookingHold(HoldID INT,BranchID INT,EmpID INT,StartAt DATETIME2,EndAt DATETIME2,Status NVARCHAR(20),ExpiresAt DATETIME2,HoldKey NVARCHAR(200));
      IF OBJECT_ID(N'dbo.PlatformOutbox',N'U') IS NULL CREATE TABLE dbo.PlatformOutbox(Id BIGINT IDENTITY PRIMARY KEY,TenantId UNIQUEIDENTIFIER,AggregateType NVARCHAR(64),AggregateId NVARCHAR(128),EventType NVARCHAR(128),Payload NVARCHAR(MAX),IdempotencyKey NVARCHAR(256),CorrelationId NVARCHAR(128),OccurredAt DATETIME2,Status NVARCHAR(32),Attempts INT);
      CREATE TABLE dbo.TblPublicBookingRescheduleRequest(
        RescheduleRequestID BIGINT IDENTITY(1,1) PRIMARY KEY,
        IdempotencyKey NVARCHAR(128) NOT NULL UNIQUE, RequestFingerprint CHAR(64) NOT NULL,
        BookingCode NVARCHAR(32) NOT NULL, Status NVARCHAR(24) NOT NULL,
        ResponseJson NVARCHAR(MAX) NULL, LastErrorCode NVARCHAR(64) NULL,
        NotificationSent BIT NOT NULL DEFAULT(0), CreatedAt DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME(),
        CompletedAt DATETIME2(0) NULL);
   `);
   const call=()=>rescheduleGET(new NextRequest('https://fixture.example/api/internal/member-booking/reschedule-readiness',{headers:{authorization:'Bearer '+key}}));
   const before=poolCalls;
   const response=await call();expect(response.status).toBe(200);
   const b=await response.json();expect(poolCalls-before).toBe(1);expect(b).toMatchObject({cutCanonicalPairVerified:true,rescheduleSchemaReady:true,rescheduleActivationReady:false,rescheduleActiveReady:false,rescheduleEnabled:false});
   expect((await read()).rescheduleSchemaReady).toBe(false);
   const factsCall=()=>factsGET(new NextRequest('https://fixture.example/api/internal/member-booking/reschedule-schema-facts',{headers:{authorization:'Bearer '+key}}));
   const facts=await(await factsCall()).json();expect(facts.metadataProbeComplete).toBe(true);expect(MEMBER_MOVE_FACT_KEYS.every(k=>facts[k]===true)).toBe(true);
   for(const table of ['Bookings','TblBookingSlotClaim','TblPublicBookingRescheduleRequest']){
     const rows=await pool!.request().query('SELECT COUNT(*) AS n FROM dbo.'+table);expect(rows.recordset[0].n).toBe(0);
   }
   await pool!.request().query('DROP INDEX UX_RescheduleFixture_Claim ON dbo.TblBookingSlotClaim');
   const failed=await(await call()).json();expect(failed).toMatchObject({rescheduleSchemaReady:false,rescheduleActivationReady:false,rescheduleActiveReady:false});
   const index=await pool!.request().query("SELECT COUNT(*) AS n FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblBookingSlotClaim') AND name=N'UX_RescheduleFixture_Claim'");
   expect(index.recordset[0].n).toBe(0);
   const failedFacts=await(await factsCall()).json();expect(failedFacts.metadataProbeComplete).toBe(true);expect(MEMBER_MOVE_FACT_KEYS.filter(k=>failedFacts[k]===false)).toEqual(['slotClaimUniqueIndexReady']);
 });

 it('manager route reads actual isolated two-branch aggregate only, denies missing grant, and returns incomplete without repair',async()=>{
   expect(classifyProxyAuth('/api/admin/reports/booking-claims-reconciliation').kind).toBe('session_required');
   expect(proxy(new NextRequest('https://fixture.example/api/admin/reports/booking-claims-reconciliation',{headers:{authorization:'Bearer '+key}})).status).toBe(401);
   const member='713d433e-f36b-1410-8820-009ec495c7e4',actor={ok:true,userId:700,tenantId:tenant,membershipId:member,activeBranchId:1};
   const call=(query='')=>managerGET(new NextRequest('https://fixture.example/api/admin/reports/booking-claims-reconciliation'+query,{headers:{cookie:'pos_session=fixture-signed-manager-seam'}}));
   managerAuth.requireAdmin.mockResolvedValueOnce(NextResponse.json({error:'private fixture auth detail'},{status:401}));
   const before=poolCalls;expect((await call()).status).toBe(401);expect((await call('?tenant=other')).status).toBe(400);expect(poolCalls).toBe(before);
   managerAuth.requireAdmin.mockResolvedValue(actor);managerAuth.requirePageAccess.mockResolvedValue(actor);managerAuth.requireBranchReportAccess.mockResolvedValue({userId:700,tenantId:tenant,branchId:1,canViewReports:true});
   managerAuth.requirePageAccess.mockResolvedValueOnce(NextResponse.json({error:'denied'},{status:403}));
   expect((await call()).status).toBe(403);expect(poolCalls).toBe(before);
   managerAuth.requireBranchReportAccess.mockResolvedValueOnce({userId:700,tenantId:tenant,branchId:1,canViewReports:false});
   expect((await call()).status).toBe(403);expect(poolCalls).toBe(before);
   let result=await call();expect(result.status).toBe(200);expect(await result.json()).toMatchObject({incompleteReason:'INSTALLED_SCHEMA_UNPROVEN',scopeVerified:false,complete:false,structuralReady:false,activeBookings:0});
   target='cloud';try{const calls=poolCalls;const wrongPool=await(await call()).json();expect(wrongPool).toMatchObject({incompleteReason:'LOCAL_IDENTITY_UNPROVEN',complete:false,activeBookings:0});expect(poolCalls).toBe(calls);}finally{target='local';}
   // Fixture-only replay of installed schema and exact two branch reporting grants.
   await pool!.request().query(`
     CREATE UNIQUE INDEX UX_RescheduleFixture_Claim ON dbo.TblBookingSlotClaim(EmpID,AbsoluteSlotStartUtc);
     CREATE TABLE dbo.TenantMembership(MembershipId UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,LegacyUserId INT NOT NULL);
     CREATE TABLE dbo.TblUserBranchAccess(UserID INT,BranchID INT,IsActive BIT,CanViewReports BIT,ValidFrom DATETIME2,ValidTo DATETIME2 NULL);
     INSERT dbo.TenantMembership VALUES('713d433e-f36b-1410-8820-009ec495c7e4','413d433e-f36b-1410-8820-009ec495c7e1',700);
     INSERT dbo.TblUserBranchAccess VALUES(700,1,1,1,'2020-01-01',NULL),(700,3,1,0,'2020-01-01',NULL);
     ALTER TABLE dbo.QueueTickets ADD BranchID INT,ClientID INT,BookingID INT;
     ALTER TABLE dbo.TblBookingHold ADD SessionKey NVARCHAR(128);
     ALTER TABLE dbo.TblBookingAddonTransferRequest ADD BranchID INT,OriginalEmpID INT,TenantId NVARCHAR(100),ProID INT,BookingServiceID INT;
     ALTER TABLE dbo.TblinvServHead ADD invID INT;
     INSERT dbo.TblEmp VALUES(9030,'413d433e-f36b-1410-8820-009ec495c7e1',N'Private Fixture Employee',N'Barber',1,N'full_time',0,'09:00','23:00');
   `);
   expect((await call()).status).toBe(403);
   await pool!.request().query("UPDATE dbo.TblUserBranchAccess SET CanViewReports=1 WHERE UserID=700 AND BranchID=3");
   const day=shiftBusinessDate(getCairoBusinessDate(),2),start=new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:'15:00'})),end=new Date(start.getTime()+1800000);
   await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).input('day',mssql.Date,day).input('start',mssql.DateTime2,start).input('end',mssql.DateTime2,end).query(`
    INSERT dbo.Bookings(BookingID,BookingCode,BranchID,ClientID,AssignedEmpID,BookingDate,StartTime,EndTime,Status,PublicWorkDate,PublicDayOffset,AbsoluteStartUtc,AbsoluteEndUtc)
      SELECT TOP(1) 9031,N'PRIVATE-FIXTURE-CODE',1,ClientID,9030,@day,'15:00','15:30',N'confirmed',@day,0,@start,@end FROM dbo.TblClient WHERE TenantId=@tenant ORDER BY ClientID
   `);
   result=await call();expect(result.status).toBe(200);const mismatch=await result.json();
   expect(result.headers.get('Cache-Control')).toContain('no-store');expect(mismatch).toMatchObject({incompleteReason:'NONE',scopeVerified:true,complete:true,structuralReady:false,activeBookings:1,bookingClaimMismatches:1});
   for(const secret of [tenant,member,'9030','9031','PRIVATE-FIXTURE-CODE','Private Fixture Employee','last132_agent','drvo_agent'])expect(JSON.stringify(mismatch)).not.toContain(secret);
   await pool!.request().input('start',mssql.DateTime2,start).query(`INSERT dbo.TblBookingSlotClaim(BookingID,EmpID,BranchID,AbsoluteSlotStartUtc,ClaimType,HoldToken,ExpiresAtUtc)
     SELECT 9031,9030,1,DATEADD(minute,v.n,@start),N'BOOKING',NULL,NULL FROM (VALUES(0),(5),(10),(15),(20),(25))v(n)`);
   const clean=await(await call()).json();expect(clean).toMatchObject({incompleteReason:'NONE',scopeVerified:true,complete:true,structuralReady:true,activeBookings:1,bookingClaimMismatches:0});
   const lock=new mssql.Transaction(pool!);await lock.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
   try{
    await lock.request().query("UPDATE dbo.Bookings SET Notes=N'PRIVATE-LOCK-FIXTURE' WHERE BookingID=9031");
    const blocked=await(await call()).json();expect(blocked).toMatchObject({incompleteReason:'SOURCE_EVIDENCE_UNPROVEN',complete:false,structuralReady:false,activeBookings:0,orphanClaims:0});
    expect(JSON.stringify(blocked)).not.toContain('PRIVATE-LOCK-FIXTURE');
   }finally{await lock.rollback();}
   await pool!.request().query("UPDATE dbo.TblBranch SET BranchCode=N'FIXTURE-WRONG' WHERE BranchID=3");
   try{expect(await(await call()).json()).toMatchObject({incompleteReason:'CUT_SCOPE_UNPROVEN',complete:false,activeBookings:0});}
   finally{await pool!.request().query("UPDATE dbo.TblBranch SET BranchCode=N'CAMP_CAESAR' WHERE BranchID=3");}
   await pool!.request().query(`
     WITH n AS(SELECT ROW_NUMBER() OVER(ORDER BY a.n,b.n,c.n) i FROM (VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9))a(n) CROSS JOIN (VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9))b(n) CROSS JOIN (VALUES(0),(1),(2))c(n))
     INSERT dbo.Bookings(BookingID,BookingCode,BranchID,ClientID,AssignedEmpID,BookingDate,StartTime,EndTime,Status,PublicWorkDate,PublicDayOffset,AbsoluteStartUtc,AbsoluteEndUtc)
     SELECT 20000+n.i,N'CAP-FIXTURE',b.BranchID,b.ClientID,b.AssignedEmpID,b.BookingDate,b.StartTime,b.EndTime,N'confirmed',b.PublicWorkDate,b.PublicDayOffset,b.AbsoluteStartUtc,b.AbsoluteEndUtc FROM n CROSS JOIN dbo.Bookings b WHERE b.BookingID=9031 AND n.i<=251`);
   try{const capped=await(await call()).json();expect(capped).toMatchObject({incompleteReason:'SOURCE_EVIDENCE_UNPROVEN',complete:false,structuralReady:false,activeBookings:0,bookingClaimMismatches:0,orphanClaims:0});expect(JSON.stringify(capped)).not.toContain('CAP-FIXTURE');}
   finally{await pool!.request().query("DELETE dbo.Bookings WHERE BookingID BETWEEN 20001 AND 20251");}

   const proof=await pool!.request().query("SELECT (SELECT COUNT(*) FROM dbo.Bookings WHERE BookingID=9031) bookings,(SELECT COUNT(*) FROM dbo.TblBookingSlotClaim WHERE BookingID=9031) claims,@@LOCK_TIMEOUT lockTimeout");
   expect(proof.recordset[0]).toMatchObject({bookings:1,claims:6,lockTimeout:-1});
   await pool!.request().query("UPDATE dbo.TblBookingSlotClaim SET BranchID=4 WHERE BookingID=9031");
   const outside=await(await call()).json();expect(outside).toMatchObject({incompleteReason:'SOURCE_EVIDENCE_UNPROVEN',complete:false,structuralReady:false,activeBookings:0,bookingClaimMismatches:0,orphanClaims:0});
   expect((await pool!.request().query("SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9031 AND BranchID=4")).recordset[0].n).toBe(6);
   await pool!.request().query("UPDATE dbo.TblBookingSlotClaim SET BranchID=1 WHERE BookingID=9031;INSERT dbo.TblEmp VALUES(9033,'513d433e-f36b-1410-8820-009ec495c7e2',N'Foreign fixture employee',N'Barber',1,N'full_time',0,'09:00','23:00');INSERT dbo.Bookings(BookingID,BookingCode,BranchID,ClientID,AssignedEmpID,BookingDate,StartTime,EndTime,Status,PublicWorkDate,PublicDayOffset,AbsoluteStartUtc,AbsoluteEndUtc) SELECT 9032,N'FOREIGN-FIXTURE',1,ClientID,9033,BookingDate,StartTime,EndTime,N'confirmed',PublicWorkDate,PublicDayOffset,AbsoluteStartUtc,AbsoluteEndUtc FROM dbo.Bookings WHERE BookingID=9031");
   const foreignInside=await(await call()).json();expect(foreignInside).toMatchObject({incompleteReason:'SOURCE_EVIDENCE_UNPROVEN',complete:false,structuralReady:false,activeBookings:0,bookingClaimMismatches:0,activeQueues:0,orphanClaims:0});
   expect((await pool!.request().query("SELECT COUNT(*) n FROM dbo.Bookings WHERE BookingID=9032 AND AssignedEmpID=9033")).recordset[0].n).toBe(1);
   await pool!.request().query("DELETE dbo.Bookings WHERE BookingID=9032;UPDATE dbo.TblBookingSlotClaim SET EmpID=9033 WHERE BookingID=9031");
   const foreignClaim=await(await call()).json();expect(foreignClaim).toMatchObject({incompleteReason:'SOURCE_EVIDENCE_UNPROVEN',complete:false,structuralReady:false,activeBookings:0,orphanClaims:0});
   expect((await pool!.request().query("SELECT COUNT(*) n FROM dbo.TblBookingSlotClaim WHERE BookingID=9031 AND EmpID=9033")).recordset[0].n).toBe(6);
   managerAuth.requireAdmin.mockResolvedValueOnce({...actor,tenantId:'513d433e-f36b-1410-8820-009ec495c7e2'});
   const calls=poolCalls;expect((await call()).status).toBe(403);expect(poolCalls).toBe(calls);
 });
});
