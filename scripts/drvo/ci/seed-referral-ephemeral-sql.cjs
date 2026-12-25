// Runs exclusively on the existing localhost-only disposable December CI fixture.
const fs=require('node:fs');
const sql=require('mssql');
if(process.env.CI!=='true'||process.env.DECEMBER_EPHEMERAL_SQL!=='1'||process.env.CUT_CLUB_EPHEMERAL_SQL!=='1'||process.env.CUT_CLUB_EPHEMERAL_HOST!=='127.0.0.1'||!process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD||process.env.DB_SERVER||process.env.CLOUD_DB_SERVER)throw Error('REFERRAL_UNSAFE_FIXTURE');
async function main(){
 const pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password:process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD,options:{encrypt:false,trustServerCertificate:true}}).connect();
 try{
 const r=await pool.request().query("SELECT DB_NAME() db,SUSER_SNAME() login");
 if(r.recordset[0]?.db!=='last132_agent'||r.recordset[0]?.login!=='drvo_agent')throw Error('REFERRAL_UNSAFE_DB');
 await pool.request().query(`
 IF OBJECT_ID(N'dbo.TblReferralCustomerCode',N'U') IS NOT NULL OR COL_LENGTH(N'dbo.TblinvServHead',N'Payment') IS NOT NULL THROW 51902,'REFERRAL_FIXTURE_ALREADY_EXISTS',1;
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClient') AND name=N'UX_TblClient_Tenant_ClientID')
 CREATE UNIQUE INDEX UX_TblClient_Tenant_ClientID ON dbo.TblClient(TenantId,ClientID);
 ALTER TABLE dbo.TblinvServHead ADD Payment DECIMAL(10,2) NOT NULL DEFAULT(0),Dis DECIMAL(10,2) NOT NULL DEFAULT(0),invDate DATE NOT NULL DEFAULT(CAST(GETDATE() AS DATE));
 ALTER TABLE dbo.TblinvServPayment ADD PayValue DECIMAL(10,2) NOT NULL DEFAULT(0);
 ALTER TABLE dbo.TblPro ADD Bonus DECIMAL(10,2) NOT NULL DEFAULT(0), ProName NVARCHAR(120) NULL, ProType NVARCHAR(16) NULL;
 ALTER TABLE dbo.TblLoyaltyStoreItem ADD NameEn NVARCHAR(100) NULL,DescriptionAr NVARCHAR(350) NULL,
 PriceCoins DECIMAL(18,2) NOT NULL DEFAULT(0),ServiceID INT NULL,StockQuantity INT NULL,
 UnlimitedStock BIT NOT NULL DEFAULT(0),ExpiresAfterDays INT NULL,SalonID INT NULL,
 IsActive BIT NOT NULL DEFAULT(1),ItemType NVARCHAR(30) NOT NULL DEFAULT(N'FREE_SERVICE'),SortOrder INT NOT NULL DEFAULT(0);
 ALTER TABLE dbo.Location ADD BranchCode NVARCHAR(64) NULL;
 CREATE TABLE dbo.TblPaymentMethods(PaymentID INT PRIMARY KEY,TenantId UNIQUEIDENTIFIER NOT NULL);
 ALTER TABLE dbo.TblClientLoyalty ADD LifetimeEarnedPoints DECIMAL(18,2) NOT NULL DEFAULT(0), UpdatedAt DATETIME2 NULL;
 ALTER TABLE dbo.TblLoyaltyTier ADD MinLifetimePoints INT NOT NULL DEFAULT(0), IsActive BIT NOT NULL DEFAULT(1);
 ALTER TABLE dbo.TblLoyaltyPointLedger ADD PointsBefore DECIMAL(18,2) NULL, PointsAfter DECIMAL(18,2) NULL,
   SourceInvID INT NULL, SourceInvType NVARCHAR(20) NULL, Notes NVARCHAR(500) NULL, IdempotencyKey NVARCHAR(100) NULL;
 CREATE SEQUENCE dbo.ReferralFixtureLedgerId AS INT START WITH 100000 INCREMENT BY 1;
 CREATE SEQUENCE dbo.ReferralFixtureWalletId AS INT START WITH 900000 INCREMENT BY 1;
 `);
 await pool.request().query(`ALTER TABLE dbo.TblLoyaltyPointLedger ADD CONSTRAINT DF_ReferralFixtureLedgerId DEFAULT(NEXT VALUE FOR dbo.ReferralFixtureLedgerId) FOR LedgerID;`);
 await pool.request().query(`ALTER TABLE dbo.TblClientLoyalty ADD CONSTRAINT DF_ReferralFixtureWalletId DEFAULT(NEXT VALUE FOR dbo.ReferralFixtureWalletId) FOR ClientLoyaltyID;`);
 await pool.request().query(`CREATE UNIQUE INDEX UX_ReferralFixturePointKey ON dbo.TblLoyaltyPointLedger(IdempotencyKey) WHERE IdempotencyKey IS NOT NULL;`);
 await pool.request().query(`
 DECLARE @t UNIQUEIDENTIFIER='413d433e-f36b-1410-8820-009ec495c7e1',@f UNIQUEIDENTIFIER='513d433e-f36b-1410-8820-009ec495c7e2';
 INSERT dbo.TblPaymentMethods VALUES(1,@t),(2,@t),(3,@t),(99,@f);
 INSERT dbo.Location(TenantId,LegacyBranchId,Status) VALUES(@f,99,'active');
 UPDATE dbo.Location SET BranchCode=CONCAT(N'Branch ',LegacyBranchId);
 UPDATE dbo.TblPro SET ProName=CONCAT(N'Catalog ',ProID);
 INSERT dbo.TblPro(ProID,TenantId,CatID,SPrice1,ProName,ProType) VALUES
 (199,@f,1,100,N'Foreign item',N'serv'),
 (22,@t,2,100,N'Fixture retail product',N'pro'),
 (39,@f,1,100,N'Fixture foreign service',N'serv');
 UPDATE dbo.TblPro SET ProType=N'serv' WHERE ProID IN(9,11) AND TenantId=@t;
 UPDATE dbo.TblPro SET ProType=N'pro' WHERE ProID=99 AND TenantId=@t;
 UPDATE dbo.TblLoyaltyStoreItem SET NameEn=N'Face Mask',PriceCoins=50,ServiceID=39,StockQuantity=3,SortOrder=1 WHERE ItemID=15;
 INSERT dbo.TblLoyaltyStoreItem(ItemID,NameAr,NameEn,PriceCoins,ServiceID,StockQuantity,UnlimitedStock,ExpiresAfterDays,SalonID,IsActive,ItemType,SortOrder)
 VALUES(16,N'حمام زيت',N'Oil Bath',50,22,3,0,30,NULL,1,N'FREE_SERVICE',2),
       (17,N'عناية بالبشرة',N'Skin Care',80,11,3,0,30,NULL,1,N'FREE_SERVICE',3),
       (18,N'قص شعر',N'Hair Cut',100,9,0,0,30,NULL,1,N'FREE_SERVICE',4),
       (19,N'خارج النطاق',N'Not approved',1,9,3,0,30,NULL,1,N'FREE_SERVICE',5);
 INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES
 (201,@t,'01000000201',N'Synthetic referral owner'),(202,@t,'01000000202',N'Synthetic referred'),
 (203,@t,'01000000203',N'Synthetic rollback'),(204,@t,'01000000204',N'Synthetic retry'),
 (205,@t,'01000000205',N'Synthetic old'),(206,@t,'01000000206',N'Synthetic race'),
 (207,@t,'01000000207',N'Synthetic invalid payment'),(208,@t,'01000000208',N'Synthetic foreign method');
 `);
 for(const name of ['023-referral-discounts','024-pos-sale-idempotency','041-pos-sale-invoice-history','043-referral-program-drafts','044-referral-program-lifecycle','045-referral-program-allocation','046-referral-program-vouchers','047-referral-program-credit','048-referral-credit-restoration']){
  for(const batch of fs.readFileSync('db/drvo-migrations/'+name+'/schema.sql','utf8').split(/^GO\s*$/mi)){
   if(batch.trim())await pool.request().batch(batch);
  }
 }
 console.log('Permanent referrals disposable SQL fixture: DRVO-023/024/031/033/034/035/036/037/038 schema applied');
 }finally{await pool.close();}
}
main().catch(e=>{console.error('Referral fixture failed:',e.message);process.exitCode=1;});
