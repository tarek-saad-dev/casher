/** Isolated GitHub Actions SQL 2022 only — never runs on a real salon DB. */
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const sessionDigest=createHash('sha256').update('cutclub-member-session-v1:').update('A'.repeat(43)).digest('hex');
const sql=require('mssql');
const host='127.0.0.1',sa=process.env.CUT_CLUB_CLAIM_EPHEMERAL_SA_PASSWORD,agent=process.env.CUT_CLUB_CLAIM_EPHEMERAL_AGENT_PASSWORD;
if(process.env.CI!=='true'||process.env.CUT_CLUB_CLAIM_EPHEMERAL_SQL!=='1'||
  process.env.CUT_CLUB_CLAIM_EPHEMERAL_HOST!==host||!sa||!agent||
  process.env.CLOUD_DB_SERVER||process.env.DB_SERVER)
  throw Error('CLAIM_SQL_FIXTURE_REFUSES_UNSAFE_ENV');
const cfg=(u,p,db='master')=>({server:host,port:1433,database:db,user:u,password:p,
  options:{encrypt:false,trustServerCertificate:true},connectionTimeout:2500,requestTimeout:30000,
  pool:{max:10,min:0,idleTimeoutMillis:5000}});
const delay=n=>new Promise(r=>setTimeout(r,n));
async function pool(config){
  for(let i=0;i<60;i++){
    try{return await new sql.ConnectionPool(config).connect();}
    catch(e){if(i===59)throw e;await delay(1500);}
  }
}
async function main(){
  const root=await pool(cfg('sa',sa));
  try{
    await root.request().query(`
      IF DB_ID(N'last132_agent') IS NOT NULL THROW 51991,'CLAIM_SQL_COLLISION',1;
      CREATE DATABASE last132_agent;
    `);
    await root.request().query(`CREATE LOGIN drvo_agent WITH PASSWORD='${agent.replaceAll("'","''")}',CHECK_POLICY=OFF;`);
  }finally{await root.close();}
  const db=await pool(cfg('sa',sa,'last132_agent'));
  try{
    await db.request().query(`
      CREATE USER drvo_agent FOR LOGIN drvo_agent;
      ALTER ROLE db_owner ADD MEMBER drvo_agent;
      CREATE TABLE dbo.Tenant(TenantId UNIQUEIDENTIFIER PRIMARY KEY,Code NVARCHAR(64) NOT NULL,Status NVARCHAR(16) NOT NULL);
      INSERT dbo.Tenant VALUES('413d433e-f36b-1410-8820-009ec495c7e1',N'CASHER_BOOT',N'active');
      ALTER TABLE dbo.Tenant ADD Name NVARCHAR(200) NOT NULL DEFAULT N'Disposable fixture';
      CREATE TABLE dbo.TblBranch(BranchID INT PRIMARY KEY,BranchName NVARCHAR(100) NOT NULL);
      INSERT dbo.TblBranch VALUES(1,N'جليم – سابا باشا');
      CREATE TABLE dbo.TblClient(ClientID INT NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL);
      CREATE TABLE dbo.TblPro(ProID INT NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,isDeleted BIT NOT NULL,SPrice1 DECIMAL(18,2) NOT NULL);
      CREATE TABLE dbo.TblLoyaltyStoreItem(
        ItemID INT NOT NULL PRIMARY KEY,ItemType NVARCHAR(40) NOT NULL,
        ServiceID INT NULL,SalonID INT NULL,IsActive BIT NOT NULL,
        PriceCoins DECIMAL(18,2) NOT NULL DEFAULT 200,MinTierID INT NULL,
        UnlimitedStock BIT NOT NULL DEFAULT 0,StockQuantity INT NULL DEFAULT 1,
        ExpiresAfterDays INT NULL DEFAULT 30,UpdatedAt DATETIME NOT NULL DEFAULT GETDATE());
      CREATE TABLE dbo.TblClientInventory(
        InventoryID INT IDENTITY(1,1) NOT NULL PRIMARY KEY,ClientID INT NOT NULL,ItemID INT NOT NULL,
        Quantity INT NOT NULL,Status NVARCHAR(24) NOT NULL,
        UsedInvID INT NULL,ExpiresAt DATETIME2 NULL,VoucherCode NVARCHAR(100) NOT NULL UNIQUE,
        UsedAt DATETIME NULL,PurchasedAt DATETIME NOT NULL DEFAULT GETDATE(),PurchasePriceCoins DECIMAL(18,2) NOT NULL DEFAULT 200);
      CREATE TABLE dbo.TblinvServHead(
        invID INT NOT NULL PRIMARY KEY,invType NVARCHAR(30) NOT NULL,
        ClientID INT NOT NULL,BranchID INT NOT NULL,
        GrandTotal DECIMAL(18,2) NOT NULL DEFAULT 0,Payment DECIMAL(18,2) NOT NULL DEFAULT 0,
        PayDue DECIMAL(18,2) NOT NULL DEFAULT 0,PayCash DECIMAL(18,2) NOT NULL DEFAULT 0,
        PayVisa DECIMAL(18,2) NOT NULL DEFAULT 0,PaymentMethodID INT NULL,isActive NVARCHAR(5) NOT NULL DEFAULT N'no');
      -- Additional real writer columns; nullable fixture fields keep older
      -- narrow claim tests compatible. No simulated invoice writer.
      ALTER TABLE dbo.TblinvServHead ADD invDate DATE NULL,invTime NVARCHAR(50) NULL,
        UserID INT NULL,TotalQty DECIMAL(10,2) NULL,SubTotal DECIMAL(10,2) NULL,
        Dis DECIMAL(6,2) NULL,DisVal DECIMAL(10,2) NULL,Tax DECIMAL(6,2) NULL,
        TaxVal DECIMAL(10,2) NULL,invNotes NVARCHAR(50) NULL,TotalBonus DECIMAL(10,2) NULL,
        ShiftMoveID INT NULL,ReservDate DATE NULL,ReservTime NVARCHAR(50) NULL,
        Notes NVARCHAR(100) NULL,Notes2 NVARCHAR(MAX) NULL,BusinessDayID INT NULL;
      CREATE TABLE dbo.TblSettingValues(Name NVARCHAR(50) PRIMARY KEY,Value DECIMAL(10,2));
      INSERT dbo.TblSettingValues VALUES(N'SplitClearingMethodID',799),
        (N'SplitExpenseCatID',801),(N'SplitIncomeCatID',802);
      CREATE TABLE dbo.TblPaymentMethods(PaymentID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,PaymentMethod NVARCHAR(50) NOT NULL);
      CREATE TABLE dbo.Location(LegacyBranchId INT,TenantId UNIQUEIDENTIFIER,Status NVARCHAR(20),
        LocationId UNIQUEIDENTIFIER NOT NULL DEFAULT NEWID(),BranchCode NVARCHAR(64) NOT NULL DEFAULT N'FIXTURE',
        Timezone NVARCHAR(64) NOT NULL DEFAULT N'Africa/Cairo');
      INSERT dbo.Location(LegacyBranchId,TenantId,Status) VALUES(1,'413d433e-f36b-1410-8820-009ec495c7e1',N'active'),
        (2,'413d433e-f36b-1410-8820-009ec495c7e1',N'active');
      CREATE TABLE dbo.TblUser(UserID INT PRIMARY KEY,UserName NVARCHAR(100) NOT NULL,UserLevel NVARCHAR(30) NOT NULL,isDeleted BIT NOT NULL DEFAULT 0);
      INSERT dbo.TblUser(UserID,UserName,UserLevel) VALUES(7,N'Fixture staff',N'user');
      CREATE TABLE dbo.TenantMembership(MembershipId UNIQUEIDENTIFIER PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,LegacyUserId INT NOT NULL);
      INSERT dbo.TenantMembership VALUES('77777777-7777-4777-8777-777777777777','413d433e-f36b-1410-8820-009ec495c7e1',7);
      CREATE TABLE dbo.TblCashMove(invID INT NOT NULL,invType NVARCHAR(30) NOT NULL);
      CREATE TABLE dbo.TblinvServPayment(invID INT NOT NULL,invType NVARCHAR(30) NOT NULL);
      INSERT dbo.TblPaymentMethods VALUES
        (701,'413d433e-f36b-1410-8820-009ec495c7e1',N'بدون تحصيل - CUT CLUB'),
        (702,'413d433e-f36b-1410-8820-009ec495c7e1',N'بدون تحصيل - عرض ديسمبر'),
        (703,'00000000-0000-4000-8000-000000000001',N'بدون تحصيل - CUT CLUB');
      CREATE TABLE dbo.TblinvServDetail(
        invID INT NOT NULL,invType NVARCHAR(30) NOT NULL,ProID INT NOT NULL,
        SPrice DECIMAL(18,2) NOT NULL,SPriceAfterDis DECIMAL(18,2) NOT NULL,
        Qty INT NOT NULL);
      CREATE TABLE dbo.TblInventoryUsageLog(
        UsageID INT IDENTITY(1,1) PRIMARY KEY,InventoryID INT NOT NULL,
        ClientID INT NOT NULL,InvID INT NULL,BookingID INT NULL,
        ActionType NVARCHAR(50) NOT NULL,UsedAt DATETIME NOT NULL,Notes NVARCHAR(500) NULL);
      INSERT dbo.TblClient VALUES
        (7,'413d433e-f36b-1410-8820-009ec495c7e1'),
        (8,'413d433e-f36b-1410-8820-009ec495c7e1');
      INSERT dbo.TblPro VALUES
        (39,'413d433e-f36b-1410-8820-009ec495c7e1',0,200),
        (22,'413d433e-f36b-1410-8820-009ec495c7e1',0,200),
        (9901,'00000000-0000-4000-8000-000000000001',0,200),
        (9902,'413d433e-f36b-1410-8820-009ec495c7e1',1,200);
      ALTER TABLE dbo.TblPro ADD PPrice DECIMAL(10,2) NULL,ProType NVARCHAR(50) NULL,Bonus DECIMAL(10,2) NOT NULL DEFAULT 0,CatID INT NULL;
      UPDATE dbo.TblPro SET ProType=N'serv';
      -- Production keeps the catalog category on TblCat; the campaign service guard reads its CatType.
      CREATE TABLE dbo.TblCat(CatID INT NOT NULL PRIMARY KEY,TenantId UNIQUEIDENTIFIER NULL,CatType NVARCHAR(16) NULL);
      ALTER TABLE dbo.TblinvServDetail ADD EmpID INT NULL,Dis DECIMAL(8,2) NULL,
        DisVal DECIMAL(8,2) NULL,SValue DECIMAL(10,2) NULL,PPrice DECIMAL(10,2) NULL,
        PValue DECIMAL(10,2) NULL,ProType NVARCHAR(50) NULL,Notes NVARCHAR(50) NULL,
        Bonus DECIMAL(8,2) NULL,ReservDate DATE NULL,UnitCostSnapshot DECIMAL(10,2) NULL;
      ALTER TABLE dbo.TblClient ADD Name NVARCHAR(100) NULL,Mobile NVARCHAR(30) NULL;
      CREATE UNIQUE INDEX UX_TblClient_Tenant_ClientID ON dbo.TblClient(TenantId,ClientID);
      INSERT dbo.TblPaymentMethods VALUES(1,'413d433e-f36b-1410-8820-009ec495c7e1',N'Cash');
      ALTER TABLE dbo.TblPro ADD ProName NVARCHAR(100) NULL;
      CREATE TABLE dbo.TblEmp(EmpID INT PRIMARY KEY,EmpName NVARCHAR(100),TenantId UNIQUEIDENTIFIER NOT NULL);
      -- Combined mutation guard intentionally checks exact tenant finance categories.
      -- This sale-only disposable fixture has no deduction or advance movements.
      CREATE TABLE dbo.TblExpINCat(ExpINID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,ExpINType NVARCHAR(30),CatName NVARCHAR(100));
      CREATE TABLE dbo.TblExpCatEmpMap(ExpINID INT,EmpID INT,TxnKind NVARCHAR(20),IsActive BIT);
      INSERT dbo.TblEmp(EmpID,EmpName,TenantId) VALUES(7,N'Fixture employee','413d433e-f36b-1410-8820-009ec495c7e1');
      CREATE TABLE dbo.CutClubMemberAccount(AccountID UNIQUEIDENTIFIER PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,LegacyClientID INT NULL,PhoneNormalized NVARCHAR(20) NOT NULL,LinkStatus VARCHAR(24) NOT NULL,AccessStatus VARCHAR(16) NOT NULL);
      CREATE TABLE dbo.CutClubCustomerSession(TokenDigest CHAR(64) PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,AccountID UNIQUEIDENTIFIER NOT NULL,RevokedAtUtc DATETIME2 NULL,ExpiresAtUtc DATETIME2 NOT NULL);
      INSERT dbo.CutClubMemberAccount VALUES('11111111-1111-4111-8111-111111111111','413d433e-f36b-1410-8820-009ec495c7e1',7,'201000000000','ACTIVE','ENABLED');
      INSERT dbo.CutClubCustomerSession VALUES('${sessionDigest}','413d433e-f36b-1410-8820-009ec495c7e1','11111111-1111-4111-8111-111111111111',NULL,DATEADD(MINUTE,30,SYSUTCDATETIME()));
      CREATE TABLE dbo.TblLoyaltyTier(TierID INT PRIMARY KEY,SortOrder INT NOT NULL,IsActive BIT NOT NULL,MinLifetimePoints INT NOT NULL DEFAULT 0);
      INSERT dbo.TblLoyaltyTier(TierID,SortOrder,IsActive) VALUES(1,1,1);
      CREATE TABLE dbo.TblClientLoyalty(ClientLoyaltyID INT IDENTITY(100,1) PRIMARY KEY,ClientID INT NOT NULL,PointsBalance DECIMAL(18,2) NOT NULL,LifetimeEarnedPoints DECIMAL(18,2) NOT NULL DEFAULT 500,TierID INT NOT NULL,IsActive BIT NOT NULL,UpdatedAt DATETIME NOT NULL DEFAULT GETDATE());
      INSERT dbo.TblClientLoyalty(ClientID,PointsBalance,TierID,IsActive) VALUES(7,500,1,1);
      CREATE TABLE dbo.TblLoyaltyPointLedger(SourceInvID INT NULL,LedgerID INT IDENTITY(1,1) PRIMARY KEY,
        ClientID INT NULL,ClientLoyaltyID INT NULL,MovementType NVARCHAR(40) NULL,PointsDelta DECIMAL(18,2) NULL,
        PointsBefore DECIMAL(18,2) NULL,PointsAfter DECIMAL(18,2) NULL,IdempotencyKey NVARCHAR(100) NULL,CreatedAt DATETIME NULL,SourceInvType NVARCHAR(20) NULL,Notes NVARCHAR(200) NULL);
      CREATE UNIQUE INDEX UX_FixtureLoyaltyPointLedger_IdempotencyKey ON dbo.TblLoyaltyPointLedger(IdempotencyKey) WHERE IdempotencyKey IS NOT NULL;
      CREATE TABLE dbo.TreasuryMovementRegistry(
        Id INT IDENTITY(1,1) PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL,
        IdempotencyKey NVARCHAR(256) NOT NULL,Fingerprint NVARCHAR(128) NOT NULL DEFAULT N'fixture',
        Kind NVARCHAR(32) NOT NULL DEFAULT N'sale',CashMoveId INT NOT NULL DEFAULT 0,
        TransferGroupKey NVARCHAR(256) NULL,OriginalIdempotencyKey NVARCHAR(256) NULL,SourceRef NVARCHAR(256) NULL,
        UNIQUE(TenantId,IdempotencyKey));

      ALTER TABLE dbo.TblCashMove ADD ID INT IDENTITY(1,1),PaymentMethodID INT NULL,
        GrandTolal DECIMAL(10,2) NULL,inOut NVARCHAR(10) NULL,Notes NVARCHAR(100) NULL,
        IsReversed BIT NULL,ReversalOfCashMoveId INT NULL,BranchID INT NULL,BusinessDayID INT NULL,ShiftMoveID INT NULL,
        invDate DATE NULL,invTime NVARCHAR(50) NULL,ClientID INT NULL,ExpINID INT NULL;
      ALTER TABLE dbo.TblinvServPayment ADD PaymentMethodID INT NULL,PayValue DECIMAL(10,2) NULL,
        PayDate DATE NULL,PayTime NVARCHAR(50) NULL,Notes NVARCHAR(100) NULL,ShiftMoveID INT NULL;
      CREATE TABLE dbo.TblSensitiveActionAuditLog(
        AuditID INT IDENTITY(1,1) PRIMARY KEY,ActionType NVARCHAR(100),ActionLabel NVARCHAR(200),
        EntityType NVARCHAR(100),EntityID NVARCHAR(200),PerformedByUserID INT,PerformedByUserName NVARCHAR(100),
        UserRolesSnapshot NVARCHAR(MAX),ActionMethod NVARCHAR(20),EndpointPath NVARCHAR(300),
        OldData NVARCHAR(MAX),NewData NVARCHAR(MAX),ChangedFields NVARCHAR(MAX),Reason NVARCHAR(500),
        RiskLevel NVARCHAR(30),RequestID NVARCHAR(100),IPAddress NVARCHAR(100),UserAgent NVARCHAR(500),
        ExecutionStatus NVARCHAR(30),ErrorMessage NVARCHAR(MAX));
      INSERT dbo.TblLoyaltyStoreItem(ItemID,ItemType,ServiceID,SalonID,IsActive) VALUES(15,'FREE_SERVICE',39,NULL,1);
      SET IDENTITY_INSERT dbo.TblClientInventory ON;
      INSERT dbo.TblClientInventory(InventoryID,ClientID,ItemID,Quantity,Status,VoucherCode)
        VALUES(31,7,15,1,N'ACTIVE',N'CUT-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
      SET IDENTITY_INSERT dbo.TblClientInventory OFF;
    `);
    // Representative legacy predicate, not a copy of the live salon trigger.
    await db.request().query(`
      CREATE TRIGGER dbo.InsCashMoveSales ON dbo.TblinvServHead AFTER INSERT AS
      BEGIN
        SET NOCOUNT ON;
        -- TreasuryMovementRegistry fixture; existing December guard retained.
        INSERT dbo.TblCashMove(invID,invType,BranchID,BusinessDayID,ShiftMoveID,invDate,invTime,PaymentMethodID,GrandTolal,inOut,IsReversed)
          SELECT i.invID,i.invType,i.BranchID,i.BusinessDayID,i.ShiftMoveID,i.invDate,i.invTime,i.PaymentMethodID,i.GrandTotal,N'in',0 FROM inserted i
          WHERE i.invType = N'مبيعات'
          AND i.BranchID IS NOT NULL AND i.PaymentMethodID IS NOT NULL
          -- DECEMBER_ZERO_PAYMENT_STAGING_GUARD
          AND NOT(i.PaymentMethodID=702 AND i.GrandTotal=0);
      END;
    `);
  }finally{await db.close();}
  const local=await pool(cfg('drvo_agent',agent,'last132_agent'));
  try{
    await local.request().query(fs.readFileSync('docs/cut-club/sql/cashier-invoice-claim-staging-only.sql','utf8'));
    for(const file of ['reward-command-staging-v2.sql','reward-intent-staging-v1.sql','reward-account-provenance-staging-v1.sql']){
      await local.request().query(fs.readFileSync('docs/cut-club/sql/'+file,'utf8'));
    }
    for(const batch of fs.readFileSync('db/drvo-migrations/024-pos-sale-idempotency/schema.sql','utf8').split(/^GO\s*$/mi)){
      if(batch.trim())await local.request().query(batch);
    }
    // Reuse immutable referral schema, rather than duplicate the ledger DDL.
    for(const name of ['023-referral-discounts','041-pos-sale-invoice-history','043-referral-program-drafts','044-referral-program-lifecycle','045-referral-program-allocation','046-referral-program-vouchers','047-referral-program-credit','048-referral-credit-restoration']){
      for(const batch of fs.readFileSync('db/drvo-migrations/'+name+'/schema.sql','utf8').split(/^GO\s*$/mi)){
        if(batch.trim())await local.request().batch(batch);
      }
    }
    for(const batch of fs.readFileSync('db/migrations/proposed-invoice-correction-event.sql','utf8').split(/^GO\s*$/mi)){
      if(batch.trim())await local.request().batch(batch);
    }
    for(const batch of fs.readFileSync('db/migrations/proposed-invoice-correction-replacement.sql','utf8').split(/^GO\s*$/mi)){
      if(batch.trim())await local.request().batch(batch);
    }
    const h=await local.request().query("SELECT CONVERT(varchar(64),HASHBYTES('SHA2_256',OBJECT_DEFINITION(OBJECT_ID(N'dbo.InsCashMoveSales'))),2) AS Hash");
    const hash=h.recordset[0]?.Hash;
    if(!/^[A-F0-9]{64}$/.test(hash||''))throw Error('FIXTURE_TRIGGER_HASH_MISSING');
    const source=fs.readFileSync('docs/cut-club/sql/zero-payment-trigger-staging-reviewed.sql','utf8');
    const configure=(approvedHash)=>source
      .replace('@approvedTriggerHash VARCHAR(64)=NULL',"@approvedTriggerHash VARCHAR(64)='"+approvedHash+"'")
      .replace('@method INT=NULL','@method INT=701')
      .replace('@branchA INT=NULL','@branchA INT=1')
      .replace('@approval NVARCHAR(200)=NULL',"@approval NVARCHAR(200)=N'DISPOSABLE CI ONLY'");
    let rejected=false;
    try{await local.request().query(configure('0'.repeat(64)));}catch(e){if(!String(e.message).includes('CUT_CLUB_TRIGGER_HASH_MISMATCH'))throw e;rejected=true;}
    if(!rejected)throw Error('UNREVIEWED_TRIGGER_PATCH_ACCEPTED');
    await local.request().query(configure(hash));
    const r=await local.request().query(`
      SELECT DB_NAME() AS Db,SUSER_SNAME() AS LoginName,
        OBJECT_ID(N'dbo.CutClubVoucherInvoiceClaim',N'U') AS Claim
    `);
    if(r.recordset[0]?.Db!=='last132_agent'||r.recordset[0]?.LoginName!=='drvo_agent'||!r.recordset[0]?.Claim)
      throw Error('STAGE_CLAIM_SCHEMA_UNAVAILABLE');
    console.log('Disposable CUT CLUB invoice voucher claim stage ready');
  }finally{await local.close();}
}
main().catch(e=>{console.error('CUT CLUB claim ephemeral fixture failed:',e.message);process.exitCode=1;});
