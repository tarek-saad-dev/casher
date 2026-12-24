/**
 * CUT CLUB referral tree fixture. Only a disposable localhost SQL Server 2022 container on GitHub
 * Actions; never a VPS. Creates the few legacy tables the tree reads, then applies DRVO migration 052
 * twice (it must be re-runnable).
 */
const fs=require('node:fs');
const sql=require('mssql');
const host='127.0.0.1';
const DB='cutclub_tree_disposable';
const saPass=process.env.CUT_CLUB_TREE_EPHEMERAL_SA_PASSWORD;
if(process.env.CI!=='true'||process.env.CUT_CLUB_TREE_EPHEMERAL_SQL!=='1'||
   process.env.CUT_CLUB_TREE_EPHEMERAL_HOST!==host||!saPass||
   process.env.CLOUD_DB_SERVER||process.env.DB_SERVER)
  throw Error('CUT_CLUB_TREE_FIXTURE_REFUSES_UNSAFE_ENV');
const config=(db='master')=>({
  server:host,port:1433,database:db,user:'sa',password:saPass,
  options:{encrypt:false,trustServerCertificate:true,enableArithAbort:true},
  connectionTimeout:2500,requestTimeout:30000,pool:{max:10,min:0},
});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function connect(cfg){
  for(let i=0;i<60;i++){
    try{return await new sql.ConnectionPool(cfg).connect();}
    catch(e){if(i===59)throw e;await sleep(1500);}
  }
}
async function run(){
  const root=await connect(config());
  try{
    await root.request().query(`IF DB_ID(N'${DB}') IS NOT NULL THROW 51951,'TREE_EPHEMERAL_DB_COLLISION',1; CREATE DATABASE ${DB};`);
  }finally{await root.close();}
  const db=await connect(config(DB));
  try{
    await db.request().query(`
      CREATE TABLE dbo.Location(LocationId INT IDENTITY PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,LegacyBranchId INT NOT NULL,Status NVARCHAR(16) NOT NULL);
      CREATE TABLE dbo.TblClient(ClientID INT NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,Name NVARCHAR(100) NULL,
        Mobile NVARCHAR(32) NULL,Phone NVARCHAR(32) NULL);
      CREATE TABLE dbo.TblLoyaltyTier(TierID INT NOT NULL PRIMARY KEY,TierCode NVARCHAR(20) NULL,TierNameAr NVARCHAR(50) NULL,TierNameEn NVARCHAR(50) NULL,
        SortOrder INT NULL,MinLifetimePoints DECIMAL(18,2) NULL,IsActive BIT NOT NULL);
      CREATE TABLE dbo.TblClientLoyalty(ClientLoyaltyID INT IDENTITY(1,1) NOT NULL PRIMARY KEY,ClientID INT NOT NULL,TierID INT NOT NULL,
        PointsBalance DECIMAL(10,2) NOT NULL,LifetimeEarnedPoints DECIMAL(10,2) NOT NULL,IsActive BIT NOT NULL,UpdatedAt DATETIME2 NULL);
      CREATE TABLE dbo.TblLoyaltyPointLedger(LedgerID INT IDENTITY(1,1) PRIMARY KEY,ClientID INT NOT NULL,ClientLoyaltyID INT NOT NULL,
        MovementType NVARCHAR(40) NOT NULL,PointsDelta DECIMAL(10,2) NOT NULL,PointsBefore DECIMAL(10,2) NOT NULL,PointsAfter DECIMAL(10,2) NOT NULL,
        SourceInvID INT NULL,SourceInvType NVARCHAR(20) NULL,Notes NVARCHAR(500) NULL,IdempotencyKey NVARCHAR(100) NOT NULL,CreatedAt DATETIME2 NOT NULL);
      CREATE UNIQUE INDEX UX_TreeFixturePointKey ON dbo.TblLoyaltyPointLedger(IdempotencyKey);
      CREATE TABLE dbo.TblinvServHead(invID INT NOT NULL,invType NVARCHAR(20) NOT NULL,ClientID INT NULL,BranchID INT NOT NULL,
        GrandTotal DECIMAL(10,2) NOT NULL,Payment DECIMAL(10,2) NOT NULL,PayDue DECIMAL(10,2) NULL,isActive NVARCHAR(10) NULL,invDate DATE NOT NULL,
        PRIMARY KEY(invID,invType));
      CREATE TABLE dbo.TblReferralVisitClaim(ClaimID BIGINT IDENTITY(1,1) PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,
        ReferrerClientID INT NOT NULL,ReferredClientID INT NOT NULL,Status NVARCHAR(20) NOT NULL,FirstPaidInvID INT NULL,
        FirstPaidInvType NVARCHAR(20) NULL,ClaimedAtUtc DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME(),AppliedAtUtc DATETIME2(0) NULL,
        CONSTRAINT UQ_TreeFixtureReferred UNIQUE(TenantId,ReferredClientID),CONSTRAINT CK_TreeFixtureNoSelf CHECK(ReferrerClientID<>ReferredClientID));
    `);
    const schema=fs.readFileSync('db/drvo-migrations/052-cut-club-referral-tree/schema.sql','utf8');
    const batches=schema.split(/^\s*GO\s*$/mi).map(b=>b.trim()).filter(Boolean);
    for(let pass=1;pass<=2;pass++){
      for(const b of batches)await db.request().batch(b);
      console.log('Migration 052 applied, pass '+pass);
    }
    const r=await db.request().query(`SELECT COUNT(*) AS N FROM sys.tables WHERE name IN (N'CutClubReferralTreeSettings',N'CutClubReferralTreeAward')`);
    if(r.recordset[0].N!==2)throw Error('TREE_SCHEMA_MISSING');
  }finally{await db.close();}
}
run().then(()=>console.log('Referral tree disposable database ready')).catch(e=>{console.error(e);process.exit(1);});
