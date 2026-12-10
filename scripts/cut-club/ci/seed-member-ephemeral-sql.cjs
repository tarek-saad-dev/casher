/**
 * Disposable GitHub Actions SQL-Server fixture only.
 * NEVER accepts a remote host. Only 127.0.0.1 in an isolated runner.
 * Never uses staging/production DB credentials.
 */
const fs=require('node:fs');
const sql=require('mssql');
const host='127.0.0.1';
const saPassword=process.env.CUT_CLUB_EPHEMERAL_SA_PASSWORD;
const agentPassword=process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;
if(process.env.CUT_CLUB_EPHEMERAL_SQL!=='1' || !saPassword || !agentPassword ||
  process.env.CI!=='true' || process.env.CUT_CLUB_EPHEMERAL_HOST!==host){
  throw Error('CUT_CLUB_SQL_FIXTURE_REFUSES_UNSAFE_ENVIRONMENT');
}
function config(user,password,database='master') {
  return {server:host,port:1433,database,user,password,
    options:{encrypt:false,trustServerCertificate:true,enableArithAbort:true},
    connectionTimeout:2000,requestTimeout:30000,pool:{max:5,min:0,idleTimeoutMillis:5000}};
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function connect(cfg) {
  for(let i=0;i<60;i++){
    try{return await new sql.ConnectionPool(cfg).connect();}
    catch(e){if(i===59)throw e;await sleep(2000);}
  }
}
async function main(){
  const master=await connect(config('sa',saPassword));
  try{
    await master.request().query(`
      IF DB_ID(N'last132_agent') IS NOT NULL
        THROW 51900,'CUT_CLUB_DISPOSABLE_DB_MUST_NOT_EXIST',1;
      CREATE DATABASE [last132_agent];
    `);
    await master.request().query(`
      CREATE LOGIN [drvo_agent] WITH PASSWORD = '${agentPassword.replaceAll("'","''")}',CHECK_POLICY=OFF;
    `);
  }finally{await master.close();}
  const sa=await connect(config('sa',saPassword,'last132_agent'));
  try{
    await sa.request().query(`
      CREATE USER [drvo_agent] FOR LOGIN [drvo_agent];
      ALTER ROLE db_owner ADD MEMBER [drvo_agent];
      CREATE TABLE dbo.Tenant(TenantId UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,Code NVARCHAR(64) NOT NULL UNIQUE,Status NVARCHAR(16) NOT NULL);
      CREATE TABLE dbo.TblClient(
        ClientID INT NOT NULL PRIMARY KEY, TenantId UNIQUEIDENTIFIER NOT NULL,
        Mobile NVARCHAR(30) NOT NULL, Name NVARCHAR(100) NULL
      );
      CREATE TABLE dbo.TblLoyaltyTier(
        TierID INT NOT NULL PRIMARY KEY, TierNameAr NVARCHAR(100) NULL, TierCode NVARCHAR(50) NOT NULL, IsActive BIT NOT NULL DEFAULT(1)
      );
      CREATE TABLE dbo.TblClientLoyalty(
        ClientLoyaltyID INT NOT NULL PRIMARY KEY, ClientID INT NOT NULL,
        PointsBalance DECIMAL(18,2) NULL, TierID INT NULL,
        TotalVisits INT NULL, IsActive BIT NOT NULL DEFAULT(1),
        LifetimeEarnedPoints DECIMAL(18,2) NOT NULL DEFAULT 0,
        LifetimeAdjustedPoints DECIMAL(18,2) NOT NULL DEFAULT 0, TotalSpend DECIMAL(18,2) NOT NULL DEFAULT 0
      );
      CREATE TABLE dbo.TblLoyaltyStoreCategory(
        CategoryID INT IDENTITY(1,1) NOT NULL PRIMARY KEY, SalonID INT NULL,
        Code NVARCHAR(50) NOT NULL, NameAr NVARCHAR(200) NOT NULL, NameEn NVARCHAR(200) NOT NULL,
        DescriptionAr NVARCHAR(500) NULL, DescriptionEn NVARCHAR(500) NULL, Icon NVARCHAR(100) NULL,
        SortOrder INT NOT NULL DEFAULT(0), IsActive BIT NOT NULL DEFAULT(1),
        CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(), UpdatedAt DATETIME2 NULL
      );
      CREATE TABLE dbo.TblLoyaltyStoreItem(
        ItemID INT IDENTITY(1,1) NOT NULL PRIMARY KEY, CategoryID INT NOT NULL
          REFERENCES dbo.TblLoyaltyStoreCategory(CategoryID), SalonID INT NULL,
        Code NVARCHAR(50) NOT NULL, NameAr NVARCHAR(200) NULL, NameEn NVARCHAR(200) NOT NULL,
        DescriptionAr NVARCHAR(500) NOT NULL, DescriptionEn NVARCHAR(500) NOT NULL,
        ItemType NVARCHAR(50) NOT NULL, PriceCoins DECIMAL(18,2) NOT NULL, Value DECIMAL(18,2) NULL,
        ServiceID INT NULL, ProductID INT NULL, MinTierID INT NULL REFERENCES dbo.TblLoyaltyTier(TierID),
        StockQuantity INT NULL, UnlimitedStock BIT NOT NULL DEFAULT(0), ExpiresAfterDays INT NULL,
        ImageUrl NVARCHAR(500) NULL, BadgeText NVARCHAR(100) NULL, IsFeatured BIT NOT NULL DEFAULT(0),
        IsActive BIT NOT NULL DEFAULT(1), SortOrder INT NOT NULL DEFAULT(0),
        CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(), UpdatedAt DATETIME2 NULL
      );
      CREATE TABLE dbo.TblMysteryBoxReward(
        RewardID INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        BoxItemID INT NOT NULL REFERENCES dbo.TblLoyaltyStoreItem(ItemID),
        SalonID INT NULL, RewardItemID INT NULL REFERENCES dbo.TblLoyaltyStoreItem(ItemID),
        RewardType NVARCHAR(30) NOT NULL, RewardValue DECIMAL(18,2) NOT NULL,
        ProbabilityWeight INT NOT NULL, NameAr NVARCHAR(200) NOT NULL, NameEn NVARCHAR(200) NOT NULL,
        IsActive BIT NOT NULL DEFAULT(1), CreatedAt DATETIME2 NOT NULL, UpdatedAt DATETIME2 NULL,
        -- Synthetic failure injection only: proves transaction rollback when the second reward fails.
        CONSTRAINT CK_DisposableRewardFailure CHECK (RewardValue <> 12345.67)
      );
      CREATE TABLE dbo.TblClientInventory(
        InventoryID INT NOT NULL PRIMARY KEY, ClientID INT NOT NULL, ItemID INT NOT NULL,
        Status VARCHAR(24) NOT NULL, ExpiresAt DATETIME2 NULL,
        PurchasedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
      );
      CREATE TABLE dbo.TblLoyaltyPointLedger(
        LedgerID INT NOT NULL PRIMARY KEY, ClientID INT NOT NULL,
        ClientLoyaltyID INT NOT NULL, MovementType VARCHAR(50) NOT NULL,
        PointsDelta DECIMAL(18,2) NOT NULL, CreatedAt DATETIME2 NOT NULL,
        PointsBefore DECIMAL(18,2) NOT NULL DEFAULT 0, PointsAfter DECIMAL(18,2) NOT NULL DEFAULT 0,
        SourceInvID INT NULL, SourceInvType NVARCHAR(20) NULL, InvoiceAmount DECIMAL(18,2) NULL,
        MultiplierApplied DECIMAL(18,2) NULL, ShiftMoveID INT NULL, UserID INT NULL,
        Notes NVARCHAR(200) NULL, IdempotencyKey NVARCHAR(100) NULL
      );
      INSERT dbo.Tenant(TenantId,Code,Status) VALUES
        ('413d433e-f36b-1410-8820-009ec495c7e1','CUT_SALON_TEST','active'),
        ('513d433e-f36b-1410-8820-009ec495c7e2','FOREIGN_TEST','active');
      INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES
        (7,'413d433e-f36b-1410-8820-009ec495c7e1','01557994946',N'عميل تجريبي'),
        (8,'413d433e-f36b-1410-8820-009ec495c7e1','01557994946',N'سجل ثانٍ'),
        (70,'513d433e-f36b-1410-8820-009ec495c7e2','01557994946',N'عميل مستأجر آخر');
      INSERT dbo.TblLoyaltyTier(TierID,TierNameAr,TierCode) VALUES(1,N'ذهبي',N'GOLD');
      INSERT dbo.TblClientLoyalty(ClientLoyaltyID,ClientID,PointsBalance,TierID,TotalVisits)
        VALUES(1007,7,225.75,1,8),(1008,8,810.00,1,3),(1070,70,9000.00,1,2);
      INSERT dbo.TblLoyaltyStoreCategory (SalonID,Code,NameAr,NameEn)
        VALUES(NULL,N'GLOBAL',N'عام',N'Global');
      SET IDENTITY_INSERT dbo.TblLoyaltyStoreItem ON;
      INSERT dbo.TblLoyaltyStoreItem(ItemID,CategoryID,SalonID,Code,NameAr,NameEn,ItemType,PriceCoins,MinTierID,ServiceID,DescriptionAr,DescriptionEn,UnlimitedStock)
        VALUES(15,1,NULL,N'GLOBAL',N'ماسك وجه',N'Global',N'CUSTOM',10,1,NULL,N'',N'',1);
      SET IDENTITY_INSERT dbo.TblLoyaltyStoreItem OFF;
      INSERT dbo.TblClientInventory(InventoryID,ClientID,ItemID,Status,PurchasedAt)
        VALUES(31,7,15,'ACTIVE',SYSUTCDATETIME()),
              (32,8,15,'ACTIVE',SYSUTCDATETIME()),
              (33,70,15,'ACTIVE',SYSUTCDATETIME());
      INSERT dbo.TblLoyaltyPointLedger
        (LedgerID,ClientID,ClientLoyaltyID,MovementType,PointsDelta,CreatedAt)
        VALUES(51,7,1007,'EARN_SALE',25.25,GETDATE()),
              (52,8,1008,'EARN_SALE',2.00,GETDATE()),
              (53,70,1070,'EARN_SALE',999.00,GETDATE()),
              (54,70,1007,'EARN_SALE',777.00,GETDATE()); -- deliberately inconsistent ownership, must never surface
    `);
  }finally{await sa.close();}
  const agent=await connect(config('drvo_agent',agentPassword,'last132_agent'));
  try{
    const migration=fs.readFileSync('db/drvo-migrations/026-cut-club-member-wallet/schema.sql','utf8');
    const result=await agent.request().query(migration);
    const verified=await agent.request().query(`
      SELECT CASE WHEN OBJECT_ID(N'dbo.CutClubMemberAccount',N'U') IS NOT NULL
        AND OBJECT_ID(N'dbo.CutClubOtpPending',N'U') IS NOT NULL
        AND OBJECT_ID(N'dbo.CutClubCustomerSession',N'U') IS NOT NULL
        THEN 1 ELSE 0 END AS ok
    `);
    if(verified.recordset[0]?.ok!==1)
      throw Error('CUT_CLUB_MEMBER_MIGRATION_DID_NOT_CREATE_TABLES');
    console.log('CUT CLUB isolated SQL fixture+STAGING-GUARDED member migration PASS');
  }finally{await agent.close();}
}
async function addCatalogPhase(){
  if (process.env.DB_SERVER || process.env.CLOUD_DB_SERVER || process.env.CUT_CLUB_STAGING_PASSWORD)
    throw Error('UNSAFE_DISPOSABLE_CATALOG_PHASE');
  const agent=await connect(config('drvo_agent',agentPassword,'last132_agent'));
  try{
    const identity=await agent.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
    if(identity.recordset[0]?.db!=='last132_agent'||identity.recordset[0]?.login!=='drvo_agent')
      throw Error('DISPOSABLE_CATALOG_PHASE_IDENTITY_MISMATCH');
    await agent.request().query(`
      IF (SELECT COUNT(*) FROM dbo.TblLoyaltyStoreItem)<>1 OR
         (SELECT COUNT(*) FROM dbo.TblLoyaltyStoreCategory)<>1 OR
         NOT EXISTS(SELECT 1 FROM dbo.TblLoyaltyStoreItem WHERE ItemID=15 AND Code=N'GLOBAL' AND SalonID IS NULL)
        THROW 51901,'DISPOSABLE_CATALOG_PHASE_EXPECTED_BASE_FIXTURE',1;
      INSERT dbo.TblLoyaltyStoreCategory(SalonID,Code,NameAr,NameEn)
        VALUES(42,N'SCOPED',N'خاص',N'Scoped'),(NULL,N'MIXED',N'مشترك',N'Mixed');
      SET IDENTITY_INSERT dbo.TblLoyaltyStoreItem ON;
      INSERT dbo.TblLoyaltyStoreItem(ItemID,CategoryID,SalonID,Code,NameAr,NameEn,ItemType,PriceCoins,MinTierID,ServiceID,DescriptionAr,DescriptionEn)
        VALUES(16,2,42,N'SCOPED',N'خاص',N'Scoped',N'CUSTOM',20,NULL,NULL,N'',N''),
              (17,3,42,N'MIXED',N'خاص',N'Mixed',N'CUSTOM',30,NULL,NULL,N'',N''),
              (18,1,NULL,N'LINKED',N'مرتبط',N'Linked',N'CUSTOM',40,NULL,123,N'',N'');
      SET IDENTITY_INSERT dbo.TblLoyaltyStoreItem OFF;
    `);
    console.log('DISPOSABLE_CATALOG_PHASE_PASS');
  }finally{await agent.close();}
}
(process.argv[2]==='--catalog-phase'?addCatalogPhase():main()).catch(err=>{console.error('Isolated SQL fixture failed:',err.message);process.exitCode=1;});
