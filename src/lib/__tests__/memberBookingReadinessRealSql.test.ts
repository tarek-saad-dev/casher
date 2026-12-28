import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
import mssql from 'mssql';
const enabled=process.env.CI==='true'&&process.env.CUT_CLUB_EPHEMERAL_SQL==='1'&&process.env.CUT_CLUB_EPHEMERAL_HOST==='127.0.0.1';
let pool:mssql.ConnectionPool|null=null;let approved=false,poolCalls=0;
let target:'local'|'cloud'='local',configDb='last132_agent';
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default,getCurrentDbTarget:()=>target,getDbConnectionInfo:()=>({target,local:{database:configDb}}),getPool:async()=>{poolCalls++;if(!approved||!pool||target!=='local')throw Error('ISOLATED_POOL_REQUIRED');return pool;}}));
import {GET} from '@/app/api/internal/member-booking/readiness/route';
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
});