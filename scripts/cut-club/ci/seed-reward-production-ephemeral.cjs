/**
 * CUT CLUB production-mode reward purchase fixture.
 * Only a disposable localhost SQL 2022 container on GitHub Actions; never a VPS.
 * The database is NOT named last132_agent, so the production port (which refuses
 * the staging name) can be exercised. Applies DRVO migration 049 twice, then
 * rewards v2 (migration 050) twice, with a second customer who has gems.
 */
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const sql=require('mssql');
const digestOf=t=>createHash('sha256').update('cutclub-member-session-v1:').update(t).digest('hex');
const sessionDigest=digestOf('A'.repeat(43));
const gemSessionDigest=digestOf('B'.repeat(43));
const host='127.0.0.1';
const DB='cutclub_prod_disposable';
const saPass=process.env.CUT_CLUB_REWARD_EPHEMERAL_SA_PASSWORD;
if(process.env.CI!=='true'||process.env.CUT_CLUB_REWARD_EPHEMERAL_SQL!=='1'||
   process.env.CUT_CLUB_REWARD_EPHEMERAL_HOST!==host||!saPass||
   process.env.CLOUD_DB_SERVER||process.env.DB_SERVER)
  throw Error('CUT_CLUB_PRODUCTION_FIXTURE_REFUSES_UNSAFE_ENV');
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
const T='413d433e-f36b-1410-8820-009ec495c7e1';
async function run(){
  const root=await connect(config());
  try{
    await root.request().query(`IF DB_ID(N'${DB}') IS NOT NULL THROW 51950,'REWARD_EPHEMERAL_DB_COLLISION',1; CREATE DATABASE ${DB};`);
  }finally{await root.close();}
  const db=await connect(config(DB));
  try{
    await db.request().query(`
      CREATE TABLE dbo.Tenant(TenantId UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,Code NVARCHAR(64) NOT NULL,Status NVARCHAR(16) NOT NULL,Name NVARCHAR(100) NULL);
      CREATE TABLE dbo.Location(LocationId INT IDENTITY PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,LegacyBranchId INT NOT NULL,Status NVARCHAR(16) NOT NULL);
      CREATE TABLE dbo.TblClient(ClientID INT NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,Mobile NVARCHAR(32) NOT NULL DEFAULT '01000000000');
      CREATE TABLE dbo.CutClubMemberAccount(AccountID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,LegacyClientID INT NULL,PhoneNormalized NVARCHAR(20) NOT NULL,LinkStatus VARCHAR(24) NOT NULL,AccessStatus VARCHAR(16) NOT NULL);
      CREATE TABLE dbo.CutClubCustomerSession(TokenDigest CHAR(64) NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,AccountID UNIQUEIDENTIFIER NOT NULL,RevokedAtUtc DATETIME2 NULL,ExpiresAtUtc DATETIME2 NOT NULL);
      CREATE TABLE dbo.TblPro(ProID INT NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,isDeleted BIT NOT NULL DEFAULT(0),ProType NVARCHAR(50) NOT NULL);
      CREATE TABLE dbo.TblLoyaltyTier(TierID INT NOT NULL PRIMARY KEY,SortOrder INT NOT NULL,IsActive BIT NOT NULL);
      CREATE TABLE dbo.TblClientLoyalty(ClientLoyaltyID INT NOT NULL PRIMARY KEY,ClientID INT NOT NULL,PointsBalance DECIMAL(18,2) NOT NULL,
        TierID INT NOT NULL,IsActive BIT NOT NULL,UpdatedAt DATETIME NOT NULL DEFAULT GETDATE());
      CREATE TABLE dbo.TblLoyaltyStoreItem(ItemID INT NOT NULL PRIMARY KEY,SalonID INT NULL,ServiceID INT NULL,ItemType NVARCHAR(50) NOT NULL,
        PriceCoins DECIMAL(18,2) NOT NULL,Value DECIMAL(18,2) NULL,MinTierID INT NULL,IsActive BIT NOT NULL,UnlimitedStock BIT NOT NULL,StockQuantity INT NULL,
        ExpiresAfterDays INT NULL,UpdatedAt DATETIME NOT NULL DEFAULT GETDATE());
      CREATE TABLE dbo.TblClientInventory(InventoryID INT IDENTITY(1,1) NOT NULL PRIMARY KEY,ClientID INT NOT NULL,ItemID INT NOT NULL,
        Quantity INT NOT NULL,Status NVARCHAR(24) NOT NULL,PurchasePriceCoins DECIMAL(18,2) NOT NULL,VoucherCode NVARCHAR(100) NOT NULL UNIQUE,
        PurchasedAt DATETIME NOT NULL,ExpiresAt DATETIME2 NULL);
      CREATE TABLE dbo.TblLoyaltyPointLedger(LedgerID INT IDENTITY(1,1) PRIMARY KEY,ClientID INT NOT NULL,ClientLoyaltyID INT NOT NULL,
        MovementType NVARCHAR(40) NOT NULL,PointsDelta DECIMAL(18,2) NOT NULL,PointsBefore DECIMAL(18,2) NOT NULL,PointsAfter DECIMAL(18,2) NOT NULL,
        IdempotencyKey NVARCHAR(100) NOT NULL,CreatedAt DATETIME NOT NULL);
      CREATE TABLE dbo.TblReferralVisitClaim(ClaimID INT IDENTITY(1,1) PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,
        ReferrerClientID INT NOT NULL,Status NVARCHAR(24) NOT NULL,ClaimedAtUtc DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),AppliedAtUtc DATETIME2 NULL);
      INSERT dbo.Tenant VALUES('${T}','CASHER_BOOT','active','CUT Salon');
      INSERT dbo.Tenant VALUES('22222222-2222-4222-8222-222222222222','OTHER','active','Other');
      INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES('${T}',1,'active'),('${T}',3,'active'),('22222222-2222-4222-8222-222222222222',9,'active');
      INSERT dbo.TblClient(ClientID,TenantId) VALUES(7,'${T}');
      INSERT dbo.CutClubMemberAccount VALUES('11111111-1111-4111-8111-111111111111','${T}',7,'201000000000','ACTIVE','ENABLED');
      INSERT dbo.CutClubCustomerSession VALUES('${sessionDigest}','${T}','11111111-1111-4111-8111-111111111111',NULL,DATEADD(HOUR,1,SYSUTCDATETIME()));
      INSERT dbo.TblPro VALUES(39,'${T}',0,N'serv'),(22,'${T}',0,N'serv');
      INSERT dbo.TblLoyaltyTier VALUES(1,1,1);
      INSERT dbo.TblClientLoyalty(ClientLoyaltyID,ClientID,PointsBalance,TierID,IsActive) VALUES(100,7,500,1,1);
      INSERT dbo.TblLoyaltyStoreItem(ItemID,SalonID,ServiceID,ItemType,PriceCoins,MinTierID,IsActive,UnlimitedStock,StockQuantity,ExpiresAfterDays)
        VALUES(15,NULL,39,'FREE_SERVICE',100,1,1,0,2,30),(16,NULL,22,'FREE_SERVICE',50,1,1,1,NULL,30),
          (101,NULL,22,'FREE_SERVICE',40,1,1,0,1,NULL),(102,NULL,999,'FREE_SERVICE',40,1,1,0,5,NULL),(103,NULL,22,'FREE_SERVICE',40,1,0,0,5,NULL);
    `);
    // DRVO migration 049, twice: it must be re-runnable.
    const schema=fs.readFileSync('db/drvo-migrations/049-cut-club-reward-command/schema.sql','utf8');
    const batches=schema.split(/^\s*GO\s*$/m).map(b=>b.trim()).filter(Boolean);
    for(let pass=0;pass<2;pass++)for(const b of batches)await db.request().batch(b);
    const ok=await db.request().query(`SELECT OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') Obj,COL_LENGTH(N'dbo.CutClubRewardCommand',N'PurchaseAccountId') Col`);
    if(!ok.recordset[0].Obj||!ok.recordset[0].Col)throw Error('MIGRATION_049_NOT_APPLIED');
    // DRVO migration 050 (rewards v2), twice: it must be re-runnable on top of 049.
    const v2=fs.readFileSync('db/drvo-migrations/050-cut-club-reward-pricing-v2/schema.sql','utf8');
    for(let pass=0;pass<2;pass++)for(const b of v2.split(/^\s*GO\s*$/m).map(b=>b.trim()).filter(Boolean))await db.request().batch(b);
    const v2ok=await db.request().query(`SELECT COL_LENGTH(N'dbo.TblLoyaltyStoreItem',N'PriceGems') A,COL_LENGTH(N'dbo.CutClubRewardCommand',N'GemsCharged') B,
      (SELECT COUNT(*) FROM sys.check_constraints WHERE name=N'CK_CutClubRewardCommand_Charged') C,
      (SELECT COUNT(*) FROM sys.check_constraints WHERE name=N'CK_CutClubRewardCommand_Amounts') D`);
    const z=v2ok.recordset[0];
    if(!z.A||!z.B||z.C!==1||z.D!==0)throw Error('MIGRATION_050_NOT_APPLIED');
    // Customer 8: 300 coins, 3 gems earned (one more referral was reversed and does not count).
    await db.request().query(`
      INSERT dbo.TblClient(ClientID,TenantId) VALUES(8,'${T}');
      INSERT dbo.CutClubMemberAccount VALUES('33333333-3333-4333-8333-333333333333','${T}',8,'201000000000','ACTIVE','ENABLED');
      INSERT dbo.CutClubCustomerSession VALUES('${gemSessionDigest}','${T}','33333333-3333-4333-8333-333333333333',NULL,DATEADD(HOUR,1,SYSUTCDATETIME()));
      INSERT dbo.TblClientLoyalty(ClientLoyaltyID,ClientID,PointsBalance,TierID,IsActive) VALUES(101,8,300,1,1);
      INSERT dbo.TblReferralVisitClaim(TenantId,ReferrerClientID,Status) VALUES('${T}',8,N'APPLIED'),('${T}',8,N'APPLIED'),('${T}',8,N'APPLIED'),('${T}',8,N'REVERSED'),('${T}',7,N'APPLIED');
      INSERT dbo.TblLoyaltyStoreItem(ItemID,SalonID,ServiceID,ItemType,PriceCoins,Value,PriceGems,MinTierID,IsActive,UnlimitedStock,StockQuantity,ExpiresAfterDays)
        VALUES(201,NULL,22,'DISCOUNT_PERCENT',90,50,0,1,1,0,3,30),
              (202,NULL,39,'FREE_SERVICE',200,NULL,1,1,1,0,3,30),
              (203,NULL,22,'FREE_SERVICE',0,NULL,2,1,1,0,1,NULL),
              (204,NULL,22,'DISCOUNT_PERCENT',40,150,0,1,1,0,5,NULL),
              (205,NULL,22,'DISCOUNT_PERCENT',0,50,0,1,1,0,5,NULL),
              (206,NULL,22,'DISCOUNT_PERCENT',40,12.5,0,1,1,0,5,NULL);
    `);
    console.log('CUT CLUB production reward fixture PASS (migrations 049 and 050 applied twice)');
  }finally{await db.close();}
}
run().catch(e=>{console.error('Ephemeral CUT CLUB production reward fixture failed:',e.message);process.exitCode=1;});
