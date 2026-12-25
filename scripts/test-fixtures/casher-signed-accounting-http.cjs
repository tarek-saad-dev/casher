// Actual signed HTTP against network-none synthetic SQL only; no live secrets/data.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn,execFileSync}=require('node:child_process'),{randomUUID,randomBytes,createHmac}=require('node:crypto'),sql=require('mssql');
const tenant='413d433e-f36b-1410-8820-009ec495c7e1',other='f13d433e-f36b-4410-8820-009ec495c7e1';
const secret=randomBytes(32).toString('hex'),password=process.env.CUT_CLUB_CLAIM_EPHEMERAL_AGENT_PASSWORD;
assert.equal(process.env.CI,'true');assert.equal(process.env.CASHER_SIGNED_NETWORK_NONE,'1');
assert.equal(process.env.CUT_CLUB_CLAIM_EPHEMERAL_SQL,'1');assert.equal(process.env.CUT_CLUB_CLAIM_EPHEMERAL_HOST,'127.0.0.1');assert.ok(password);
for(const key of ['DB_SERVER','DB_PASSWORD','CLOUD_DB_SERVER','CLOUD_DB_PASSWORD','LOCAL_DB_SERVER','LOCAL_DB_PASSWORD','DRVO_STAGING_DB_PASSWORD'])assert.equal(process.env[key],undefined);
assert.deepEqual(execFileSync('ip',['-o','link','show'],{encoding:'utf8'}).trim().split('\n').map(x=>x.split(': ')[1]),['lo']);
const members={7:'77777777-7777-4777-8777-777777777777',8:'88888888-8888-4888-8888-888888888888',9:'99999999-9999-4999-8999-999999999999',10:'10101010-1010-4010-8010-101010101010',11:'11111111-1111-4111-8111-111111111111'};
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
assert.match(today,/^20\d\d-\d\d-\d\d$/);
let pool,child;
async function batch(s){await pool.request().batch(s);}
async function migrate(file){for(const b of fs.readFileSync(file,'utf8').split(/^GO\s*$/im))if(b.trim())await batch(b);}
function cookie(userId,branch,tenantId=tenant){
 const payload=Buffer.from(JSON.stringify({UserID:userId,UserName:'QA signed '+userId,UserLevel:'user',ActiveBranchID:branch,ActiveBranchCode:'QA'+branch,BranchSessionVersion:1,TenantId:tenantId,MembershipId:members[userId],iat:Math.floor(Date.now()/1000)})).toString('base64url');
 return 'pos_session='+payload+'.'+createHmac('sha256',secret).update(payload).digest('base64url');
}
async function call(endpoint,who,method='GET',body){
 const r=await fetch('http://127.0.0.1:5599'+endpoint,{method,headers:{'content-type':'application/json',...(who?{cookie:who}:{})},redirect:'manual',...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(120000)});
 const raw=await r.text();let json;try{json=JSON.parse(raw)}catch{json={};}
 return {status:r.status,json,cache:r.headers.get('cache-control')};
}
function status(r,n,label){if(r.status!==n)throw Error(label+' HTTP '+r.status+' '+JSON.stringify(r.json).slice(0,300));}
function denied(r,label){assert.ok([401,403,404].includes(r.status),label+' expected denial; got '+r.status);}
function log(label){console.log('SIGNED_HTTP_PASS '+label);}
async function boot(mode){
 const env={PATH:process.env.PATH,HOME:process.env.HOME,CI:'true',NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',SESSION_COOKIE_SECURE:'false',SESSION_SECRET:secret,
  DB_SERVER:'127.0.0.1',DB_PORT:'1433',DB_DATABASE:'last132_agent',DB_USER:'drvo_agent',DB_PASSWORD:password,DB_ENCRYPT:'false',DB_TRUST_SERVER_CERTIFICATE:'true',
  CLOUD_DB_SERVER:'127.0.0.1',CLOUD_DB_PORT:'1433',CLOUD_DB_NAME:'last132_agent',CLOUD_DB_USER:'drvo_agent',CLOUD_DB_PASSWORD:password,CLOUD_DB_ENCRYPT:'false',CLOUD_DB_TRUST_CERT:'true',
  HAWAI_DB_CLASS:'isolated',DRVO_FORCE_POS_PATH:mode,DRVO_FORCE_POS_SALE_TREASURY_PATH:'legacy',
  PRODUCT_TARGET_RELEASE_MODE:'approved',PRODUCT_TARGET_RELEASE_SCOPES_JSON:JSON.stringify([{tenantId:tenant,branchId:1},{tenantId:tenant,branchId:2}]),
  POS_SALE_IDEMPOTENCY_ENABLED:'true',NEXT_PUBLIC_POS_SALE_IDEMPOTENCY_ENABLED:'true',EMP_LEDGER_DUAL_WRITE_ENABLED:'true',
  PRODUCT_TARGET_LEDGER_ENABLED:'true',PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED:'true',PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED:'true',
  PRODUCT_TARGET_DASHBOARD_READ_ENABLED:'true',PRODUCT_TARGET_DASHBOARD_ALLOCATIONS_ENABLED:'true',PRODUCT_TARGET_CLAIM_DASHBOARD_READ_ENABLED:'true',
  PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED:'true',CASHER_PRODUCT_TARGET_LEDGER_READ:'1',
  WHATSAPP_INTEGRATION_ENABLED:'false',WHATSAPP_SALE_ENABLED:'false',WHATSAPP_EMPLOYEE_SALE_ENABLED:'false',WHATSAPP_FIRST_TIME_ENABLED:'false'};
 child=spawn(process.execPath,[path.resolve('node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','5599'],{env,stdio:'inherit',detached:true});
 for(let i=0;i<90;i++){if(child.exitCode!==null)throw Error('Next process exited');try{const r=await call('/api/sales/product-target-availability?expectedBranchId=1');if([401,403].includes(r.status))return;}catch{}await new Promise(r=>setTimeout(r,1000));}
 throw Error('Next route not ready');
}
async function stop(){if(!child)return;const target=child;child=undefined;try{process.kill(-target.pid,'SIGTERM');}catch{}await new Promise(r=>setTimeout(r,1200));try{process.kill(-target.pid,'SIGKILL');}catch{}}
async function seed(){
 const identity=(await pool.request().query("SELECT DB_NAME() AS db,SUSER_SNAME() AS login,COUNT(*) AS invoices FROM dbo.TblinvServHead")).recordset[0];
 assert.deepEqual(identity,{db:'last132_agent',login:'drvo_agent',invoices:0});
 const ddl=`
 IF OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NOT NULL THROW 51901,'fixture already used',1;
 ALTER TABLE dbo.TblBranch ADD BranchCode nvarchar(30),ShortName nvarchar(50),Address nvarchar(200),Phone nvarchar(50),TimeZone nvarchar(64),BusinessDayCutoffTime time,DefaultOpenTime time,DefaultCloseTime time,IsActive bit NOT NULL DEFAULT 1,CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),UpdatedAt datetime2,LifecycleStatus nvarchar(30) NOT NULL DEFAULT N'INTERNAL_LIVE',PublicBookingEnabled bit NOT NULL DEFAULT 0,ExternalNotificationsEnabled bit NOT NULL DEFAULT 0;
 INSERT dbo.TblBranch(BranchID,BranchName) VALUES(2,N'QA branch 2'),(3,N'QA foreign');
 UPDATE dbo.TblBranch SET BranchCode=CONCAT(N'QA',BranchID),ShortName=CONCAT(N'QA',BranchID),TimeZone=N'Africa/Cairo',BusinessDayCutoffTime='00:00',DefaultOpenTime='00:00',DefaultCloseTime='23:59';
 UPDATE dbo.Location SET BranchCode=CONCAT(N'QA',LegacyBranchId);
 INSERT dbo.Tenant(TenantId,Code,Status,Name) VALUES('${other}',N'QA_FOREIGN',N'active',N'Synthetic foreign');
 INSERT dbo.Location(LegacyBranchId,TenantId,Status,BranchCode) VALUES(3,'${other}',N'active',N'QA3');
 ALTER TABLE dbo.TblUser ADD ShiftID int NOT NULL DEFAULT 1;
 INSERT dbo.TblUser(UserID,UserName,UserLevel) VALUES(8,N'QA staff 2',N'user'),(9,N'QA partner',N'user'),(10,N'QA foreign',N'user'),(11,N'QA cashier',N'user');
 INSERT dbo.TenantMembership VALUES('${members[8]}','${tenant}',8),('${members[9]}','${tenant}',9),('${members[10]}','${other}',10),('${members[11]}','${tenant}',11);
 CREATE TABLE dbo.TblShift(ShiftID int PRIMARY KEY,ShiftName nvarchar(50)); INSERT dbo.TblShift VALUES(1,N'QA shift');
 CREATE TABLE dbo.TblUserBranchAccess(ID int IDENTITY PRIMARY KEY,UserID int,BranchID int,IsDefault bit,CanOperate bit,CanViewReports bit,CanSwitch bit,IsActive bit,ValidFrom datetime2,ValidTo datetime2 NULL);
 INSERT dbo.TblUserBranchAccess(UserID,BranchID,IsDefault,CanOperate,CanViewReports,CanSwitch,IsActive,ValidFrom) VALUES
 (7,1,1,1,1,1,1,'2020-01-01'),(7,2,0,1,1,1,1,'2020-01-01'),(8,2,1,1,1,1,1,'2020-01-01'),(9,1,1,0,1,0,1,'2020-01-01'),(10,3,1,1,1,1,1,'2020-01-01'),(11,1,1,1,0,0,1,'2020-01-01');
 CREATE TABLE dbo.TblRoles(RoleID int PRIMARY KEY,RoleKey nvarchar(50),IsActive bit); INSERT dbo.TblRoles VALUES(1,N'super_admin',1),(2,N'partner',1),(3,N'cashier',1);
 CREATE TABLE dbo.TblUserRoles(UserID int,RoleID int); INSERT dbo.TblUserRoles VALUES(7,1),(8,1),(9,2),(10,1),(11,3);
 CREATE TABLE dbo.TblSystemPages(PageID int PRIMARY KEY,PageKey nvarchar(100),PagePath nvarchar(255),AccessMode nvarchar(30),IsActive bit);
 INSERT dbo.TblSystemPages VALUES(1,N'income.pos',N'/income/pos',N'roles',1),(2,N'treasury.daily',N'/treasury/daily',N'roles',1),(3,N'reports.partners',N'/admin/reports/partners',N'roles',1),(4,N'admin.hr',N'/admin/hr',N'roles',1),(5,N'expenses.main',N'/expenses',N'roles',1);
 CREATE TABLE dbo.TblPageRoleAccess(PageID int,RoleID int,CanView bit); INSERT dbo.TblPageRoleAccess VALUES(3,2,1),(1,3,1),(2,3,1);
 CREATE TABLE dbo.SaaSPlan(PlanCode nvarchar(32) PRIMARY KEY,DisplayName nvarchar(128),IsPublic bit,IsActive bit,SortOrder int,MaxBranches int NULL,MaxUsers int NULL,TrialDays int,PastDueGraceDays int);
 INSERT dbo.SaaSPlan VALUES(N'qa',N'QA',0,1,1,NULL,NULL,0,0);
 CREATE TABLE dbo.TenantSubscription(TenantId uniqueidentifier PRIMARY KEY,PlanCode nvarchar(32),Status nvarchar(20),Origin nvarchar(32),TrialStartedAt datetime2,TrialEndsAt datetime2,CurrentPeriodEndsAt datetime2,PastDueSince datetime2,SuspendedAt datetime2,CancelledAt datetime2,Revision int);
 INSERT dbo.TenantSubscription(TenantId,PlanCode,Status,Origin,Revision) VALUES('${tenant}',N'qa',N'active',N'onboarding',1),('${other}',N'qa',N'active',N'onboarding',1);
 CREATE TABLE dbo.TenantAppEntitlement(TenantId uniqueidentifier,AppCode nvarchar(64),Status nvarchar(20),Source nvarchar(20),InstalledAt datetime2,DisabledAt datetime2);
 INSERT dbo.TenantAppEntitlement(TenantId,AppCode,Status,Source,InstalledAt) SELECT t.TenantId,v.AppCode,N'installed',N'bootstrap',SYSUTCDATETIME() FROM dbo.Tenant t CROSS JOIN(VALUES(N'pos'),(N'treasury'),(N'payroll'),(N'reports'),(N'inventory')) v(AppCode);
 CREATE TABLE dbo.TblNewDay(ID int PRIMARY KEY,NewDay date,Status bit,BranchID int); INSERT dbo.TblNewDay VALUES(12,'${today}',1,1),(22,'${today}',1,2);
 CREATE TABLE dbo.TblShiftMove(ID int PRIMARY KEY,NewDay date,UserID int,ShiftID int,StartDate date,StartTime nvarchar(10),EndDate date NULL,EndTime nvarchar(50) NULL,Status bit,BranchID int,BusinessDayID int);
 INSERT dbo.TblShiftMove VALUES(13,'${today}',7,1,'${today}','00:00',NULL,NULL,1,1,12),(23,'${today}',8,1,'${today}','00:00',NULL,NULL,1,2,22);
 ALTER TABLE dbo.TblEmp ADD isActive bit NOT NULL DEFAULT 1,Job nvarchar(50) NULL;
 INSERT dbo.TblEmp(EmpID,EmpName,TenantId,isActive,Job) VALUES(8,N'QA employee 2','${tenant}',1,N'barber'),(9,N'QA foreign seller','${other}',1,N'barber');
 CREATE TABLE dbo.TblEmpBranchAssignment(ID int IDENTITY PRIMARY KEY,EmpID int,BranchID int,IsHomeBranch bit,CanReceiveBookings bit,IsActive bit,EffectiveFrom date,EffectiveTo date NULL);
 INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES(7,1,1,1,1,'2020-01-01'),(8,2,1,1,1,'2020-01-01'),(9,3,1,1,1,'2020-01-01');
 ALTER TABLE dbo.TblinvServDetail ALTER COLUMN Qty decimal(8,2) NOT NULL;
 ALTER TABLE dbo.TblPro ADD ProNameAr nvarchar(100) NULL;
 ALTER TABLE dbo.TblCat ADD CatName nvarchar(200) NULL;
 INSERT dbo.TblCat(CatID,TenantId,CatType) VALUES(100,'${tenant}',N'pro');
 INSERT dbo.TblPro(ProID,TenantId,isDeleted,SPrice1,PPrice,ProType,Bonus,CatID,ProName) VALUES(100,'${tenant}',0,500,250,N'pro',0,100,N'QA product');
 ALTER TABLE dbo.TblCashMove ADD CONSTRAINT UQ_QA_CashMove UNIQUE(ID);
 CREATE TABLE dbo.ProductTargetReleaseFixtureMarker(ID int PRIMARY KEY); INSERT dbo.ProductTargetReleaseFixtureMarker VALUES(1);
 `;
 for(const [i,part] of ddl.split(/(ALTER TABLE [^;]+;)/g).filter(x=>x.trim()).entries()){try{await batch(part);}catch(e){console.error('SIGNED_SEED_BATCH',i);throw e;}}
 for(const block of fs.readFileSync('db/migrations/add-branch-inventory-and-purchase-ownership.sql','utf8').split(/^GO\s*$/im))if(/CREATE TABLE dbo\.Tbl(?:BranchInventory|InventoryMovement)\s*\(/.test(block))await batch(block);
 await batch('INSERT dbo.TblBranchInventory(BranchID,ProID,QtyOnHand) VALUES(1,100,10),(2,100,10)');
 await migrate('db/migrations/create-tbl-emp-ledger-entry.sql'); await batch('ALTER TABLE dbo.TblEmpLedgerEntry ADD BranchID int NOT NULL DEFAULT(1)');
 await migrate('db/migrations/add-employee-ledger-advance-repayment-reason.sql');await migrate('db/migrations/add-emp-ledger-entry-active-ref-unique.sql');
 for(const file of ['docs/product-target-draft/apply-product-target-earning.sql','db/migrations/proposed-product-target-ledger.sql','db/migrations/proposed-product-target-correction-link.sql','db/migrations/proposed-product-target-claim-rollover.sql','db/migrations/check-product-target-readiness.sql'])await migrate(file);
 console.log('SIGNED_FIXTURE_SCHEMA_READY');
}
async function proveReadiness(){
 for(const [u,b] of [[7,1],[8,2]]){const r=await call('/api/sales/product-target-availability?expectedBranchId='+b,cookie(u,b));status(r,200,'branch '+b+' availability');assert.deepEqual(r.json,{branchId:b,state:'ready',available:true});assert.match(r.cache,/private, no-store/);log('branch '+b+' signed capability');}
 denied(await call('/api/sales/product-target-availability?expectedBranchId=2',cookie(7,1)),'branch mismatch');
 denied(await call('/api/sales/product-target-availability?expectedBranchId=1',cookie(9,1)),'partner not POS');
 const foreign=await call('/api/sales/product-target-availability?expectedBranchId=3',cookie(10,3,other));status(foreign,200,'foreign scope');assert.equal(foreign.json.available,false);assert.equal(foreign.json.state,'off');
 denied(await call('/api/sales/product-target-availability?expectedBranchId=1',cookie(10,1,other)),'foreign tenant');log('signed scope and role rejection');
}
function saleBody(seller){return {requestId:randomUUID(),clientId:7,items:[{proId:100,empId:0,sPrice:500,qty:1,dis:0,disVal:0,bonus:0,notes:'QA'}],dis:10,grandTotal:450,payCash:450,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:450}],paymentMethodId:1,notes:'signed synthetic product',...(seller==null?{}:{productSellerEmpId:seller})};}
async function snapshot(branch){return (await pool.request().input('b',sql.Int,branch).query("SELECT (SELECT COUNT(*) FROM dbo.TblinvServHead WHERE BranchID=@b) AS invoices,(SELECT COUNT(*) FROM dbo.ProductTargetEarning WHERE BranchID=@b) AS earnings,(SELECT COUNT(*) FROM dbo.ProductTargetLedgerPosting WHERE BranchID=@b) AS postings,(SELECT COUNT(*) FROM dbo.TblCashMove WHERE BranchID=@b) AS cash,(SELECT QtyOnHand FROM dbo.TblBranchInventory WHERE BranchID=@b AND ProID=100) AS stock")).recordset[0];}
async function proveSale(u,b,mode){
 const who=cookie(u,b),before=await snapshot(b);
 const noSeller=await call('/api/sales',who,'POST',saleBody(null));status(noSeller,409,mode+' required seller');assert.equal(noSeller.json.code,'PRODUCT_SELLER_REQUIRED');assert.deepEqual(await snapshot(b),before);
 const wrongSeller=await call('/api/sales',who,'POST',saleBody(b===1?8:7));status(wrongSeller,409,mode+' wrong branch seller');assert.deepEqual(await snapshot(b),before);
 const payload=saleBody(b===1?7:8);
 const r=await call('/api/sales',who,'POST',payload);status(r,201,mode+' sale');const id=r.json.invID;assert.ok(Number.isSafeInteger(id)&&id>0);
 const replay=await call('/api/sales',who,'POST',payload);status(replay,200,mode+' replay');assert.equal(replay.json.invID,id);assert.equal(replay.json.replayed,true);
 assert.deepEqual(await snapshot(b),{invoices:before.invoices+1,earnings:before.earnings+1,postings:before.postings+1,cash:before.cash+1,stock:before.stock-1});
 const evidence=(await pool.request().input('id',sql.Int,id).query("SELECT e.NetMinor,e.EarnedMinor,e.ProvenCogsMinor,e.BranchID,e.SellerEmpID,l.EntryReason,l.EntryDirection,l.Amount,l.CashMoveID FROM dbo.ProductTargetEarning e JOIN dbo.ProductTargetLedgerPosting p ON e.TenantID=p.TenantID AND e.BranchID=p.BranchID AND e.InvType=p.InvType AND e.InvID=p.InvID JOIN dbo.TblEmpLedgerEntry l ON p.LedgerEntryID=l.ID WHERE e.InvID=@id")).recordset;
 assert.equal(evidence.length,1);const e=evidence[0];assert.deepEqual([Number(e.NetMinor),Number(e.EarnedMinor),Number(e.ProvenCogsMinor),e.BranchID,e.SellerEmpID,e.EntryReason,e.EntryDirection,e.Amount,e.CashMoveID],[45000,9000,25000,b,b===1?7:8,'product_target','credit',90,null]);log(mode+' signed 20% capture, COGS, cash/stock and replay branch '+b);
}
async function proveAudit(){for(const [u,b] of [[7,1],[8,2]]){const r=await call('/api/treasury/invoice-correction-audit?day='+today+'&expectedBranchId='+b,cookie(u,b));status(r,200,'audit branch '+b);assert.equal(r.json.status,'available');assert.equal(r.json.branchId,b);assert.equal(r.json.coverage.allInvoiceTypesCovered,false);assert.equal(r.json.replacementLinksAvailable,true);}for(const u of [9,11])denied(await call('/api/treasury/invoice-correction-audit?day='+today+'&expectedBranchId=1',cookie(u,1)),'audit denied role '+u);denied(await call('/api/treasury/invoice-correction-audit?day='+today+'&expectedBranchId=2',cookie(7,1)),'audit branch mismatch');log('actual signed invoice correction review scope and roles');}
async function main(){try{pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();await seed();for(const [mode,u,b] of [['legacy',7,1],['extracted',8,2]]){await boot(mode);await proveReadiness();await proveAudit();await proveSale(u,b,mode);await stop();}console.log('SIGNED_TWO_BRANCH_POS_AND_AUDIT_PASS');}finally{await stop();if(pool)await pool.close();}}
main().catch(e=>{console.error('SIGNED_ACCOUNTING_FAILED',e);process.exitCode=1;});
