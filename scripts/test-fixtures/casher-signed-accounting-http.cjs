// Actual signed HTTP against network-none synthetic SQL only; no live secrets/data.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn,execFileSync}=require('node:child_process'),{randomUUID,randomBytes,createHmac}=require('node:crypto'),sql=require('mssql');
const tenant='413d433e-f36b-1410-8820-009ec495c7e1',other='f13d433e-f36b-4410-8820-009ec495c7e1';
const secret=randomBytes(32).toString('hex'),password=process.env.CUT_CLUB_CLAIM_EPHEMERAL_AGENT_PASSWORD;
assert.equal(process.env.CI,'true');assert.equal(process.env.CASHER_SIGNED_NETWORK_NONE,'1');
assert.equal(process.env.CUT_CLUB_CLAIM_EPHEMERAL_SQL,'1');assert.equal(process.env.CUT_CLUB_CLAIM_EPHEMERAL_HOST,'127.0.0.1');assert.ok(password);
for(const key of ['DB_SERVER','DB_PASSWORD','CLOUD_DB_SERVER','CLOUD_DB_PASSWORD','LOCAL_DB_SERVER','LOCAL_DB_PASSWORD','DRVO_STAGING_DB_PASSWORD'])assert.equal(process.env[key],undefined);
assert.deepEqual(execFileSync('ip',['-o','link','show'],{encoding:'utf8'}).trim().split('\n').map(x=>x.split(': ')[1]),['lo']);
const members={7:'77777777-7777-4777-8777-777777777777',8:'88888888-8888-4888-8888-888888888888',9:'99999999-9999-4999-8999-999999999999',10:'10101010-1010-4010-8010-101010101010',11:'11111111-1111-4111-8111-111111111111',12:'12121212-1212-4212-8212-121212121212'};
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
async function boot(mode,release='approved'){
 const env={PATH:process.env.PATH,HOME:process.env.HOME,CI:'true',NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',SESSION_COOKIE_SECURE:'false',SESSION_SECRET:secret,
  DB_SERVER:'127.0.0.1',DB_PORT:'1433',DB_DATABASE:'last132_agent',DB_USER:'drvo_agent',DB_PASSWORD:password,DB_ENCRYPT:'false',DB_TRUST_SERVER_CERTIFICATE:'true',
  CLOUD_DB_SERVER:'127.0.0.1',CLOUD_DB_PORT:'1433',CLOUD_DB_NAME:'last132_agent',CLOUD_DB_USER:'drvo_agent',CLOUD_DB_PASSWORD:password,CLOUD_DB_ENCRYPT:'false',CLOUD_DB_TRUST_CERT:'true',
  HAWAI_DB_CLASS:'isolated',DRVO_FORCE_POS_PATH:mode,DRVO_FORCE_POS_SALE_TREASURY_PATH:'legacy',
  PRODUCT_TARGET_RELEASE_MODE:release,PRODUCT_TARGET_RELEASE_SCOPES_JSON:JSON.stringify([{tenantId:tenant,branchId:1},{tenantId:tenant,branchId:2}]),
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
 INSERT dbo.TblBranch(BranchID,BranchName) VALUES(2,N'QA branch 2'),(3,N'QA foreign'),(4,N'QA same tenant outside');
 UPDATE dbo.TblBranch SET BranchCode=CONCAT(N'QA',BranchID),ShortName=CONCAT(N'QA',BranchID),TimeZone=N'Africa/Cairo',BusinessDayCutoffTime='00:00',DefaultOpenTime='00:00',DefaultCloseTime='23:59';
 UPDATE dbo.Location SET BranchCode=CONCAT(N'QA',LegacyBranchId);
 INSERT dbo.Tenant(TenantId,Code,Status,Name) VALUES('${other}',N'QA_FOREIGN',N'active',N'Synthetic foreign');
 INSERT dbo.Location(LegacyBranchId,TenantId,Status,BranchCode) VALUES(3,'${other}',N'active',N'QA3'),(4,'${tenant}',N'active',N'QA4');
 ALTER TABLE dbo.TblUser ADD ShiftID int NOT NULL DEFAULT 1;
 INSERT dbo.TblUser(UserID,UserName,UserLevel) VALUES(8,N'QA staff 2',N'user'),(9,N'QA partner',N'user'),(10,N'QA foreign',N'user'),(11,N'QA cashier',N'user'),(12,N'QA other branch',N'user');
 INSERT dbo.TenantMembership VALUES('${members[8]}','${tenant}',8),('${members[9]}','${tenant}',9),('${members[10]}','${other}',10),('${members[11]}','${tenant}',11),('${members[12]}','${tenant}',12);
 CREATE TABLE dbo.TblShift(ShiftID int PRIMARY KEY,ShiftName nvarchar(50)); INSERT dbo.TblShift VALUES(1,N'QA shift');
 CREATE TABLE dbo.TblUserBranchAccess(ID int IDENTITY PRIMARY KEY,UserID int,BranchID int,IsDefault bit,CanOperate bit,CanViewReports bit,CanSwitch bit,IsActive bit,ValidFrom datetime2,ValidTo datetime2 NULL);
 INSERT dbo.TblUserBranchAccess(UserID,BranchID,IsDefault,CanOperate,CanViewReports,CanSwitch,IsActive,ValidFrom) VALUES
 (7,1,1,1,1,1,1,'2020-01-01'),(7,2,0,1,1,1,1,'2020-01-01'),(8,2,1,1,1,1,1,'2020-01-01'),(9,1,1,0,1,0,1,'2020-01-01'),(10,3,1,1,1,1,1,'2020-01-01'),(11,1,1,1,0,0,1,'2020-01-01'),(12,4,1,1,1,1,1,'2020-01-01'),(7,4,0,1,1,1,1,'2020-01-01');
 CREATE TABLE dbo.TblRoles(RoleID int PRIMARY KEY,RoleKey nvarchar(50),IsActive bit); INSERT dbo.TblRoles VALUES(1,N'super_admin',1),(2,N'partner',1),(3,N'cashier',1);
 CREATE TABLE dbo.TblUserRoles(UserID int,RoleID int); INSERT dbo.TblUserRoles VALUES(7,1),(8,1),(9,2),(10,1),(11,3),(12,1);
 CREATE TABLE dbo.TblSystemPages(PageID int PRIMARY KEY,PageKey nvarchar(100),PagePath nvarchar(255),AccessMode nvarchar(30),IsActive bit);
 INSERT dbo.TblSystemPages VALUES(1,N'income.pos',N'/income/pos',N'roles',1),(2,N'treasury.daily',N'/treasury/daily',N'roles',1),(3,N'reports.partners',N'/admin/reports/partners',N'roles',1),(4,N'admin.hr',N'/admin/hr',N'roles',1),(5,N'expenses.main',N'/expenses',N'roles',1);
 CREATE TABLE dbo.TblPageRoleAccess(PageID int,RoleID int,CanView bit); INSERT dbo.TblPageRoleAccess VALUES(3,2,1),(1,3,1),(2,3,1);
 CREATE TABLE dbo.SaaSPlan(PlanCode nvarchar(32) PRIMARY KEY,DisplayName nvarchar(128),IsPublic bit,IsActive bit,SortOrder int,MaxBranches int NULL,MaxUsers int NULL,TrialDays int,PastDueGraceDays int);
 INSERT dbo.SaaSPlan VALUES(N'qa',N'QA',0,1,1,NULL,NULL,0,0);
 CREATE TABLE dbo.TenantSubscription(TenantId uniqueidentifier PRIMARY KEY,PlanCode nvarchar(32),Status nvarchar(20),Origin nvarchar(32),TrialStartedAt datetime2,TrialEndsAt datetime2,CurrentPeriodEndsAt datetime2,PastDueSince datetime2,SuspendedAt datetime2,CancelledAt datetime2,Revision int);
 INSERT dbo.TenantSubscription(TenantId,PlanCode,Status,Origin,Revision) VALUES('${tenant}',N'qa',N'active',N'onboarding',1),('${other}',N'qa',N'active',N'onboarding',1);
 CREATE TABLE dbo.TenantAppEntitlement(TenantId uniqueidentifier,AppCode nvarchar(64),Status nvarchar(20),Source nvarchar(20),InstalledAt datetime2,DisabledAt datetime2);
 INSERT dbo.TenantAppEntitlement(TenantId,AppCode,Status,Source,InstalledAt) SELECT t.TenantId,v.AppCode,N'installed',N'bootstrap',SYSUTCDATETIME() FROM dbo.Tenant t CROSS JOIN(VALUES(N'pos'),(N'treasury'),(N'payroll'),(N'reports'),(N'inventory')) v(AppCode);
 CREATE TABLE dbo.TblNewDay(ID int PRIMARY KEY,NewDay date,Status bit,BranchID int); INSERT dbo.TblNewDay VALUES(12,'${today}',1,1),(22,'${today}',1,2),(32,'${today}',1,3),(42,'${today}',1,4);
 CREATE TABLE dbo.TblShiftMove(ID int PRIMARY KEY,NewDay date,UserID int,ShiftID int,StartDate date,StartTime nvarchar(10),EndDate date NULL,EndTime nvarchar(50) NULL,Status bit,BranchID int,BusinessDayID int);
 INSERT dbo.TblShiftMove VALUES(13,'${today}',7,1,'${today}','00:00',NULL,NULL,1,1,12),(23,'${today}',8,1,'${today}','00:00',NULL,NULL,1,2,22),(33,'${today}',10,1,'${today}','00:00',NULL,NULL,1,3,32),(43,'${today}',12,1,'${today}','00:00',NULL,NULL,1,4,42);
 ALTER TABLE dbo.TblEmp ADD isActive bit NOT NULL DEFAULT 1,Job nvarchar(50) NULL;
 INSERT dbo.TblEmp(EmpID,EmpName,TenantId,isActive,Job) VALUES(8,N'QA employee 2','${tenant}',1,N'barber'),(9,N'QA foreign seller','${other}',1,N'barber'),(10,N'QA other branch seller','${tenant}',1,N'barber');
 CREATE TABLE dbo.TblEmpBranchAssignment(ID int IDENTITY PRIMARY KEY,EmpID int,BranchID int,IsHomeBranch bit,CanReceiveBookings bit,IsActive bit,EffectiveFrom date,EffectiveTo date NULL);
 INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES(7,1,1,1,1,'2020-01-01'),(8,2,1,1,1,'2020-01-01'),(9,3,1,1,1,'2020-01-01'),(10,4,1,1,1,'2020-01-01');
 ALTER TABLE dbo.TblinvServDetail ALTER COLUMN Qty decimal(8,2) NOT NULL;
 ALTER TABLE dbo.TblPro ADD ProNameAr nvarchar(100) NULL;
 ALTER TABLE dbo.TblCat ADD CatName nvarchar(200) NULL;
 INSERT dbo.TblCat(CatID,TenantId,CatType) VALUES(100,'${tenant}',N'pro');
 INSERT dbo.TblPro(ProID,TenantId,isDeleted,SPrice1,PPrice,ProType,Bonus,CatID,ProName) VALUES(100,'${tenant}',0,500,250,N'pro',0,100,N'QA product');
 ALTER TABLE dbo.TblCashMove ADD CONSTRAINT UQ_QA_CashMove UNIQUE(ID);
 ALTER TABLE dbo.TblExpCatEmpMap ADD ID int IDENTITY(1,1);
 INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(110,'${tenant}',N'مصروفات',N'QA employee 7'),(120,'${tenant}',N'مصروفات',N'QA employee 8'),(130,'${other}',N'مصروفات',N'QA outside foreign'),(140,'${tenant}',N'مصروفات',N'QA outside branch');
 INSERT dbo.TblExpCatEmpMap(ExpINID,EmpID,TxnKind,IsActive) VALUES(110,7,N'advance',1),(120,8,N'advance',1),(130,9,N'advance',1),(140,10,N'advance',1);
 CREATE TABLE dbo.ProductTargetReleaseFixtureMarker(ID int PRIMARY KEY); INSERT dbo.ProductTargetReleaseFixtureMarker VALUES(1);
 `;
 for(const [i,part] of ddl.split(/(ALTER TABLE [^;]+;)/g).filter(x=>x.trim()).entries()){try{await batch(part);}catch(e){console.error('SIGNED_SEED_BATCH',i);throw e;}}
 for(const block of fs.readFileSync('db/migrations/add-branch-inventory-and-purchase-ownership.sql','utf8').split(/^GO\s*$/im))if(/CREATE TABLE dbo\.Tbl(?:BranchInventory|InventoryMovement)\s*\(/.test(block))await batch(block);
 const core=fs.readFileSync('db/drvo-migrations/001-platform-core/schema.sql','utf8');
 const outboxStart=core.indexOf("  IF OBJECT_ID(N'dbo.PlatformOutbox', N'U') IS NULL"),outboxEnd=core.indexOf("  IF OBJECT_ID(N'dbo.AppRegistry', N'U') IS NULL",outboxStart);
 assert.ok(outboxStart>=0&&outboxEnd>outboxStart);await batch(core.slice(outboxStart,outboxEnd));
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
 assert.equal(evidence.length,1);const e=evidence[0];assert.deepEqual([Number(e.NetMinor),Number(e.EarnedMinor),Number(e.ProvenCogsMinor),e.BranchID,e.SellerEmpID,e.EntryReason,e.EntryDirection,e.Amount,e.CashMoveID],[45000,9000,25000,b,b===1?7:8,'product_target','credit',90,null]);log(mode+' signed 20% capture, COGS, cash/stock and replay branch '+b);return id;
}
async function proveAudit(){for(const [u,b] of [[7,1],[8,2]]){const r=await call('/api/treasury/invoice-correction-audit?day='+today+'&expectedBranchId='+b,cookie(u,b));status(r,200,'audit branch '+b);assert.equal(r.json.status,'available');assert.equal(r.json.branchId,b);assert.equal(r.json.coverage.allInvoiceTypesCovered,false);assert.equal(r.json.replacementLinksAvailable,true);}for(const u of [9,11])denied(await call('/api/treasury/invoice-correction-audit?day='+today+'&expectedBranchId=1',cookie(u,1)),'audit denied role '+u);denied(await call('/api/treasury/invoice-correction-audit?day='+today+'&expectedBranchId=2',cookie(7,1)),'audit branch mismatch');log('actual signed invoice correction review scope and roles');}

async function counts(b){
 return (await pool.request().input('b',sql.Int,b).query("SELECT (SELECT COUNT(*) FROM dbo.TblCashMove WHERE BranchID=@b) cash,(SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE BranchID=@b) ledger,(SELECT COUNT(*) FROM dbo.ProductTargetPayoutAllocation WHERE BranchID=@b) allocations,(SELECT COUNT(*) FROM dbo.ProductTargetClaimRollover WHERE BranchID=@b) moves")).recordset[0];
}
async function getPosting(invoice,b){
 const row=(await pool.request().input('b',sql.Int,b).input('id',sql.Int,invoice).query("SELECT PostingID FROM dbo.ProductTargetLedgerPosting WHERE BranchID=@b AND InvID=@id AND Kind=N'credit'")).recordset;
 assert.equal(row.length,1);const id=Number(row[0].PostingID);assert.ok(Number.isSafeInteger(id)&&id>0);return id;
}
async function dashboard(u,b,paid=0){
 const [y,m]=today.split('-');
 const endpoint='/api/reports/monthly/products?year='+y+'&month='+Number(m)+'&expectedBranchId='+b;
 const r=await call(endpoint,cookie(u,b));status(r,200,'dashboard branch '+b);
 assert.equal(r.json.branchId,b);assert.equal(r.json.invoiceCount,1);assert.equal(r.json.total,450);
 const target=r.json.dashboard.target;assert.ok(target,'verified product target projection absent');
 assert.equal(target.status,'verified');assert.equal(target.earnedMinor,9000);assert.equal(target.costMinor,25000);assert.equal(target.profitMinor,11000);
 assert.equal(target.paid.status,'verified');assert.equal(target.paid.paidMinor,paid);assert.equal(target.outstandingMinor,9000-paid);
 if(b===1)denied(await call(endpoint,cookie(9,1)),'partner products dashboard');
 log('actual dashboard branch '+b+' net 450, commission 90, COGS 250, profit 110, paid '+paid/100);
}
async function payout(u,b,invoice){
 const who=cookie(u,b),emp=b===1?7:8,posting=await getPosting(invoice,b),before=await counts(b);
 const endpoint='/api/expenses/employee-withdrawal?employeeId='+emp+'&expectedBranchId='+b;
 const preview=await call(endpoint,who);status(preview,200,'withdrawal options');assert.ok(preview.json.productOptions?.some(x=>x.postingId===posting&&x.remainingMinor===9000));
 const payload={expINID:b===1?110:120,paymentMethodId:1,amount:30,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:emp,expectedBranchId:b,purpose:'product',creditPostingId:posting}};
 const tooMuch={...payload,amount:91,idempotencyKey:randomUUID()};
 status(await call('/api/expenses',who,'POST',tooMuch),409,'payout cap');assert.deepEqual(await counts(b),before);
 const r=await call('/api/expenses',who,'POST',payload);status(r,201,'signed product withdrawal');assert.equal(r.json.productTargetAllocatedMinor,3000);assert.equal(r.json.ledgerDualWrite,true);
 const after=await counts(b);assert.deepEqual(after,{...before,cash:before.cash+1,ledger:before.ledger+1,allocations:before.allocations+1});
 const replay=await call('/api/expenses',who,'POST',payload);status(replay,200,'withdrawal replay');assert.equal(replay.json.cashMoveId,r.json.cashMoveId);assert.deepEqual(await counts(b),after);
 const actual=(await pool.request().input('cash',sql.Int,r.json.cashMoveId).query("SELECT c.GrandTolal,c.inOut,l.EntryReason,l.EntryDirection,l.Amount,a.AmountMinor,a.CreditPostingID FROM dbo.TblCashMove c JOIN dbo.TblEmpLedgerEntry l ON l.CashMoveID=c.ID JOIN dbo.ProductTargetPayoutAllocation a ON a.PayoutLedgerEntryID=l.ID WHERE c.ID=@cash")).recordset;
 assert.equal(actual.length,1);assert.deepEqual([actual[0].GrandTolal,actual[0].inOut,actual[0].EntryReason,actual[0].EntryDirection,actual[0].Amount,Number(actual[0].AmountMinor),Number(actual[0].CreditPostingID)],[30,'out','advance','debit',30,3000,posting]);
 log('signed product withdrawal branch '+b+' one 30 cash/debit/allocation; cap and replay');
}
async function rollover(u,b,invoice){
 const who=cookie(u,b),emp=b===1?7:8,posting=await getPosting(invoice,b),sourceMonth=today.slice(0,7);
 const [year,month]=sourceMonth.split('-').map(Number),destinationMonth=new Date(Date.UTC(year,month,1)).toISOString().slice(0,7);
 const endpoint='/api/admin/hr/employee-ledger/month-carryover';
 const prev=await call(endpoint+'?empId='+emp+'&branchId='+b+'&sourceMonth='+sourceMonth+'&destinationMonth='+destinationMonth+'&purpose=product&creditPostingId='+posting+'&amount=20',who);
 status(prev,200,'rollover preview');assert.equal(prev.json.executionEnabled,true);assert.equal(prev.json.sourceBalance,60);assert.equal(prev.json.destinationBalance,0);assert.equal(prev.json.selectedRemainingMinor,6000);
 const before=await counts(b),payload={purpose:'product',empId:emp,branchId:b,creditPostingId:posting,sourceMonth,destinationMonth,amount:20,expectedRemainingMinor:6000,expectedSourceBalance:60,expectedDestinationBalance:0,requestKey:randomUUID(),reason:'QA explicit noncash rollover'};
 const move=await call(endpoint,who,'POST',payload);status(move,201,'product rollover');assert.equal(move.json.amount,20);
 const after=await counts(b);assert.deepEqual(after,{...before,ledger:before.ledger+2,moves:before.moves+1});
 const retry=await call(endpoint,who,'POST',payload);status(retry,200,'rollover replay');assert.equal(retry.json.moveId,move.json.moveId);assert.deepEqual(await counts(b),after);
 const reverse={purpose:'product',empId:emp,branchId:b,creditPostingId:posting,sourceMonth,destinationMonth,originalMoveId:move.json.moveId,amountMinor:2000,requestKey:randomUUID(),reason:'QA explicit noncash rollover reversal'};
 status(await call(endpoint,who,'PATCH',reverse),200,'rollover reversal');
 assert.deepEqual(await counts(b),{...after,ledger:after.ledger+2,moves:after.moves+1});
 const next=await call(endpoint+'?empId='+emp+'&branchId='+b+'&sourceMonth='+sourceMonth+'&destinationMonth='+destinationMonth+'&purpose=product&creditPostingId='+posting+'&amount=20',who);
 status(next,200,'post reversal preview');assert.equal(next.json.sourceBalance,60);assert.equal(next.json.destinationBalance,0);assert.equal(next.json.selectedRemainingMinor,6000);
 log('signed rollover and reversal branch '+b+' noncash, exact 20+20, unchanged cash');
}
async function refund(u,b){
 const who=cookie(u,b),before=await snapshot(b),payload=saleBody(b===1?7:8);
 const sale=await call('/api/sales',who,'POST',payload);status(sale,201,'second invoice for refund');const id=sale.json.invID;
 const full=await call('/api/sales/'+id,who,'DELETE',{reason:'QA full product refund',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:450}]});
 status(full,200,'signed full refund');
 const after=await snapshot(b);assert.equal(after.invoices,before.invoices);assert.equal(after.stock,before.stock);assert.equal(after.earnings,before.earnings+1);assert.equal(after.postings,before.postings+2);
 const records=(await pool.request().input('id',sql.Int,id).query("SELECT p.Kind,l.EntryReason,l.EntryDirection,l.Amount FROM dbo.ProductTargetLedgerPosting p JOIN dbo.TblEmpLedgerEntry l ON l.ID=p.LedgerEntryID WHERE p.InvID=@id ORDER BY p.PostingID")).recordset;
 assert.deepEqual(records.map(x=>[x.Kind,x.EntryReason,x.EntryDirection,x.Amount]),[['credit','product_target','credit',90],['reversal','product_target_reversal','debit',90]]);
 const cash=(await pool.request().input('id',sql.Int,id).query("SELECT o.GrandTolal AS Original,r.GrandTolal AS Reverse,o.IsReversed FROM dbo.TblCashMove o JOIN dbo.TblCashMove r ON r.ReversalOfCashMoveId=o.ID WHERE o.invID=@id AND o.invType=N'مبيعات'")).recordset;
 assert.deepEqual(cash,[{Original:450,Reverse:-450,IsReversed:true}]);
 const audit=await call('/api/treasury/invoice-correction-audit?day='+today+'&expectedBranchId='+b,who);status(audit,200,'refund audit');assert.ok(audit.json.rows.some(r=>r.invoiceId===id&&r.disposition==='refund'));assert.ok(audit.json.rows.every(r=>r.originalBranchId===b));
 log('signed product refund branch '+b+' exact 90 reversal, original+negative receipt, stock restored and audit linked');
}


async function proveOutside(){
 for(const [u,b,t,emp,category] of [[10,3,other,9,130],[12,4,tenant,10,140]]){
 const who=cookie(u,b,t),before=await snapshot(b);
 const capability=await call('/api/sales/product-target-availability?expectedBranchId='+b,who);
 status(capability,200,'outside scope capability');assert.deepEqual(capability.json,{branchId:b,state:'off',available:false});
 const mapping=await call('/api/expenses/employee-withdrawal?employeeId='+emp+'&expectedBranchId='+b,who);
 status(mapping,200,'outside ordinary withdrawal mapping');assert.equal(mapping.json.categoryId,category);assert.ok(!Object.hasOwn(mapping.json,'productOptions'));assert.ok(!Object.hasOwn(mapping.json,'productCapacity'));
 const payment=await call('/api/expenses',who,'POST',{expINID:category,paymentMethodId:1,amount:1,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:emp,expectedBranchId:b,purpose:'product',creditPostingId:1}});
 status(payment,409,'outside product payout rejected');assert.match(payment.json.error,/تارجت المنتجات غير متاح/);
 const [year,month]=today.split('-');const product=await call('/api/reports/monthly/products?year='+year+'&month='+Number(month)+'&expectedBranchId='+b,who);
 status(product,200,'outside ordinary products dashboard');assert.equal(product.json.dashboard.target.status,'unavailable');
 const hr=await call('/api/admin/hr/employee-ledger/summary?month='+today.slice(0,7)+'&branchId='+b,who);status(hr,200,'outside ordinary HR ledger');assert.ok(!Object.hasOwn(hr.json,'productTarget'));
 const next=new Date(today+'T00:00:00Z');next.setUTCMonth(next.getUTCMonth()+1,1);
 const carry=await call('/api/admin/hr/employee-ledger/month-carryover?empId='+emp+'&branchId='+b+'&sourceMonth='+today.slice(0,7)+'&destinationMonth='+next.toISOString().slice(0,7)+'&purpose=product',who);
 status(carry,409,'outside rollover preview rejected');assert.match(carry.json.error,/تارجت المنتجات غير متاح/);
 assert.deepEqual(await snapshot(b),before);
 log('outside signed scope ordinary mapping/dashboard unchanged and product payout/rollover rejected branch '+b);
 }
}
async function provePaused(){
 for(const [u,b] of [[7,1],[8,2]]){
 const who=cookie(u,b),r=await call('/api/sales/product-target-availability?expectedBranchId='+b,who);
 status(r,200,'paused capability');assert.equal(r.json.state,'blocked');assert.equal(r.json.available,false);
 const before=await snapshot(b),sale=await call('/api/sales',who,'POST',saleBody(b===1?7:8));
 status(sale,409,'paused capture rejected');assert.deepEqual(await snapshot(b),before);
 await dashboard(u,b,3000);
 const mapping=await call('/api/expenses/employee-withdrawal?employeeId='+(b===1?7:8)+'&expectedBranchId='+b,who);
 status(mapping,200,'paused retained claim reader');assert.equal(mapping.json.productOptions.length,1);
 assert.equal(mapping.json.productOptions[0].remainingMinor,6000);
 log('paused exact branch '+b+' blocks capture and retains dashboard/withdrawal proof');
 }
}

async function proveHr(off=false){
 for(const [u,b] of [[7,1],[8,2]]){
 const who=cookie(u,b),r=await call('/api/admin/hr/employee-ledger/summary?month='+today.slice(0,7)+'&branchId=all',who);
 status(r,200,'signed HR product read');
 assert.equal(r.json.productTarget.available,true);
 const expectBranches=b===1?[1,2]:[2];
 assert.deepEqual(r.json.productTarget.authorizedBranchIds.sort((a,b)=>a-b),expectBranches);
 assert.deepEqual(r.json.productTarget.operationBranchIds.sort((a,b)=>a-b),off?[]:expectBranches);
 assert.equal(r.json.productTarget.netMinorByEmployeeBranch[(b===1?7:8)+':'+b],9000);
 assert.ok(!Object.keys(r.json.productTarget.netMinorByEmployeeBranch).some(x=>x.endsWith(':4')||x.endsWith(':3')));
 log('signed HR scope-specific target column and branch operation grants '+b);
 }
}
async function proveOff(){
 for(const [u,b] of [[7,1],[8,2]]){
 const who=cookie(u,b),before=await snapshot(b);
 const r=await call('/api/sales/product-target-availability?expectedBranchId='+b,who);
 status(r,200,'off with historical proof');assert.equal(r.json.state,'blocked');assert.equal(r.json.available,false);
 await dashboard(u,b,3000);
 const mapping=await call('/api/expenses/employee-withdrawal?employeeId='+(b===1?7:8)+'&expectedBranchId='+b,who);
 status(mapping,200,'off ordinary withdrawal mapping');assert.ok(!Object.hasOwn(mapping.json,'productOptions'));
 const attempt=await call('/api/expenses',who,'POST',{expINID:b===1?110:120,paymentMethodId:1,amount:1,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:b===1?7:8,expectedBranchId:b,purpose:'product',creditPostingId:1}});
 status(attempt,409,'off explicit product writer blocked');
 assert.deepEqual(await snapshot(b),before);
 log('off retained exact historical read but no product write/control branch '+b);
 }
}

async function proveServiceWidth(u,b,wantedType,mode){
 const who=cookie(u,b),before=await snapshot(b),payload={...saleBody(null),items:[{proId:39,empId:b===1?7:8,sPrice:200,qty:1,dis:0,disVal:0,bonus:0,notes:'QA service width'}],dis:0,grandTotal:200,payCash:200,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:200}],notes:'QA service width '+mode};
 const r=await call('/api/sales',who,'POST',payload);status(r,201,'service checkout '+mode);const id=r.json.invID;assert.ok(Number.isSafeInteger(id)&&id>0);
 const replay=await call('/api/sales',who,'POST',payload);status(replay,200,'service width replay');assert.equal(replay.json.invID,id);assert.equal(replay.json.replayed,true);
 const after=await snapshot(b);assert.deepEqual(after,{...before,invoices:before.invoices+1,cash:before.cash+1});
 const detail=(await pool.request().input('id',sql.Int,id).query("SELECT ProType,EmpID,ProID FROM dbo.TblinvServDetail WHERE invID=@id AND invType=N'مبيعات'")).recordset;
 assert.deepEqual(detail,[{ProType:wantedType,EmpID:b===1?7:8,ProID:39}]);
 const cash=(await pool.request().input('id',sql.Int,id).query("SELECT GrandTolal FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات'")).recordset;
 assert.deepEqual(cash,[{GrandTolal:200}]);
 log('service sale width '+mode+' typed '+wantedType+' exact 200 cash, replay once, no product target/inventory');return {id,payload};
}
async function assertProTypeWidth(n){const r=await pool.request().query("SELECT COL_LENGTH(N'dbo.TblinvServDetail',N'ProType') AS bytes"); assert.equal(r.recordset[0].bytes,n*2);}


async function seedOrdinaryTarget(){
 await batch('ALTER TABLE dbo.TblinvServDetail ADD ID int IDENTITY(1,1) NOT NULL UNIQUE');
 await migrate('db/migrations/create-employee-target-recalc-requests.sql');
 await migrate('db/migrations/create-employee-daily-target-system.sql');
 await migrate('db/migrations/create-tbl-emp-branch-workday-close.sql');
 // Empty synthetic tables: exact branch shape from add-employee-financial-branch-ownership.sql.
 await batch("ALTER TABLE dbo.TblEmpTargetRecalcRequest ADD BranchID int NOT NULL CONSTRAINT DF_QA_TargetQueueBranch DEFAULT 1; ALTER TABLE dbo.TblEmpTargetRecalcRequest ADD CONSTRAINT FK_TblEmpTargetRecalcRequest_BranchID FOREIGN KEY(BranchID) REFERENCES dbo.TblBranch(BranchID); DROP INDEX UX_TblEmpTargetRecalcRequest_EmpID_WorkDate ON dbo.TblEmpTargetRecalcRequest; CREATE UNIQUE INDEX UX_TblEmpTargetRecalcRequest_Emp_Branch_WorkDate ON dbo.TblEmpTargetRecalcRequest(EmpID,BranchID,WorkDate);");
 await batch("ALTER TABLE dbo.TblEmpTargetPlan ADD BranchID int NOT NULL DEFAULT 1; ALTER TABLE dbo.TblEmpDailyTarget ADD BranchID int NOT NULL DEFAULT 1; ALTER TABLE dbo.TblEmpDailyTarget DROP CONSTRAINT UQ_TblEmpDailyTarget_Emp_WorkDate; CREATE UNIQUE INDEX UX_TblEmpDailyTarget_Emp_Branch_WorkDate ON dbo.TblEmpDailyTarget(EmpID,BranchID,WorkDate);");
 await batch("INSERT dbo.TblEmpTargetPlan(EmpID,BranchID,IsEnabled,InputBasis,ConversionDays,EffectiveFrom) VALUES(7,1,1,N'monthly',26,'2020-01-01'),(8,2,1,N'monthly',26,'2020-01-01'); INSERT dbo.TblEmpTargetTier(TargetPlanID,InputStartAmount,DailyStartAmount,RatePercent,SortOrder) SELECT ID,0,0,10,1 FROM dbo.TblEmpTargetPlan;");
 // Use the actual deployed width for this separate regression.
 await migrate('db/migrations/widen-invoice-line-protype.sql');
}
async function proveNormalTargetQueue(){
 const q=(await pool.request().query("SELECT EmpID,BranchID,RequestedVersion,LastReason,SourceType FROM dbo.TblEmpTargetRecalcRequest ORDER BY BranchID")).recordset;
 console.log('ORDINARY_TARGET_QUEUE_ACTUAL',JSON.stringify(q));
 assert.deepEqual(q,[{EmpID:7,BranchID:1,RequestedVersion:1,LastReason:'invoice_create',SourceType:'TblinvServHead'},{EmpID:8,BranchID:2,RequestedVersion:1,LastReason:'invoice_create',SourceType:'TblinvServHead'}]);
 log('two service sales in two branches enqueue exactly one durable recalculation each despite retry');
}
async function proveNormalTargetLedger(expectedSales=200,expectedTarget=20){
 for(let i=0;i<60;i++){
  const r=(await pool.request().query("SELECT COUNT(*) AS n FROM dbo.TblEmpTargetRecalcRequest WHERE Status=N'completed' AND RequestedVersion=ProcessedVersion")).recordset[0];
  if(r.n===2)break;const failed=(await pool.request().query("SELECT COUNT(*) AS n FROM dbo.TblEmpTargetRecalcRequest WHERE Status=N'failed'")).recordset[0]; if(failed.n>0)break;await new Promise(x=>setTimeout(x,1000));
 }
 const q=(await pool.request().query("SELECT EmpID,BranchID,Status,RequestedVersion,ProcessedVersion,LastError FROM dbo.TblEmpTargetRecalcRequest ORDER BY BranchID")).recordset;
 console.log('ORDINARY_TARGET_QUEUE_FINAL',JSON.stringify(q));
 const ledger=(await pool.request().query("SELECT d.EmpID,d.BranchID,d.NetSalesAfterDiscount,d.TargetAmount,l.EntryReason,l.EntryDirection,l.Amount,l.CashMoveID FROM dbo.TblEmpDailyTarget d JOIN dbo.TblEmpLedgerEntry l ON l.RefID=d.ID AND l.RefType=N'TblEmpDailyTarget' ORDER BY d.BranchID")).recordset;
 console.log('ORDINARY_TARGET_LEDGER_ACTUAL',JSON.stringify(ledger));
 assert.deepEqual(ledger,[{EmpID:7,BranchID:1,NetSalesAfterDiscount:expectedSales,TargetAmount:expectedTarget,EntryReason:'target',EntryDirection:'credit',Amount:expectedTarget,CashMoveID:null},{EmpID:8,BranchID:2,NetSalesAfterDiscount:expectedSales,TargetAmount:expectedTarget,EntryReason:'target',EntryDirection:'credit',Amount:expectedTarget,CashMoveID:null}]);
 log('10 percent normal target per branch net='+expectedSales+' credit='+expectedTarget+' cash unaffected');
}

async function proveTaggedProductInvoice(u,b,mixed){
 const who=cookie(u,b),before=await snapshot(b),emp=b===1?7:8;
 const product={proId:100,empId:emp,sPrice:500,qty:1,dis:0,disVal:0,bonus:0,notes:'QA legacy attributed product'};
 const service={proId:39,empId:emp,sPrice:200,qty:1,dis:0,disVal:0,bonus:0,notes:'QA mixed service'};
 const total=mixed?700:500;
 const payload={...saleBody(null),items:mixed?[product,service]:[product],dis:0,grandTotal:total,payCash:total,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:total}],notes:mixed?'QA legacy mixed':'QA legacy all-product'};
 const r=await call('/api/sales',who,'POST',payload);status(r,201,'legacy tagged product checkout');const id=r.json.invID;
 const replay=await call('/api/sales',who,'POST',payload);status(replay,200,'tagged product replay');assert.equal(replay.json.invID,id);assert.equal(replay.json.replayed,true);
 assert.deepEqual(await snapshot(b),{...before,invoices:before.invoices+1,cash:before.cash+1,stock:before.stock-1});
 const lines=(await pool.request().input('id',sql.Int,id).query("SELECT ProType,EmpID,ProID FROM dbo.TblinvServDetail WHERE invID=@id AND invType=N'مبيعات' ORDER BY ProID")).recordset;
 assert.deepEqual(lines,mixed?[{ProType:'serv',EmpID:emp,ProID:39},{ProType:'pro',EmpID:emp,ProID:100}]:[{ProType:'pro',EmpID:emp,ProID:100}]);
 log('legacy '+(mixed?'mixed':'all-product')+' employee-attributed invoice '+total+', one receipt and stock decrement branch '+b);
}
async function waitForBranchQueue(b,version){
 for(let i=0;i<30;i++){const q=(await pool.request().input('b',sql.Int,b).query("SELECT Status,RequestedVersion,ProcessedVersion,LastError FROM dbo.TblEmpTargetRecalcRequest WHERE BranchID=@b")).recordset;if(q.length===1&&q[0].RequestedVersion===version&&['completed','failed'].includes(q[0].Status)){assert.equal(q[0].Status,'completed',JSON.stringify(q));assert.equal(q[0].ProcessedVersion,version);return;}await new Promise(x=>setTimeout(x,1000));}throw Error('ordinary target queue failed to finish expected version '+version+' branch '+b);
}


async function proveNormalReissueAndRefund(u,b,source){
 const who=cookie(u,b),endpoint='/api/sales/'+source.id,before=await snapshot(b);
 const original=(await pool.request().input('id',sql.Int,source.id).query("SELECT ID,GrandTolal FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات'")).recordset;
 assert.equal(original.length,1);assert.equal(original[0].GrandTolal,200);
 const preview=await call(endpoint+'/versioned-reissue',who);status(preview,200,'normal service reissue preview');
 const same={...source.payload,correctionMode:'same_money_reissue',versionRequestId:randomUUID(),expectedRevisionToken:preview.json.revisionToken,reason:'QA normal target unchanged reissue'};
 const exact=await call(endpoint,who,'PUT',same);status(exact,200,'normal service exact reissue');assert.equal(exact.json.invID,source.id);assert.equal(exact.json.ledgerStable,true);
 const replay=await call(endpoint,who,'PUT',same);status(replay,200,'normal exact reissue replay');assert.equal(replay.json.replayed,true);
 await waitForBranchQueue(b,3);assert.deepEqual(await snapshot(b),before);
 const second=await call(endpoint+'/versioned-reissue',who);status(second,200,'normal service change preview');
 const changed={...same,items:[{...source.payload.items[0],proId:22}],versionRequestId:randomUUID(),expectedRevisionToken:second.json.revisionToken,reason:'QA changed service same money'};
 const edit=await call(endpoint,who,'PUT',changed);status(edit,200,'normal changed service same money');assert.equal(edit.json.invID,source.id);
 await waitForBranchQueue(b,4);
 const receipt=(await pool.request().input('id',sql.Int,source.id).query("SELECT ID,GrandTolal FROM dbo.TblCashMove WHERE invID=@id AND invType=N'مبيعات'")).recordset;
 assert.deepEqual(receipt,original);assert.deepEqual(await snapshot(b),before);
 const details=(await pool.request().input('id',sql.Int,source.id).query("SELECT ProID,EmpID,ProType FROM dbo.TblinvServDetail WHERE invID=@id AND invType=N'مبيعات'")).recordset;
 assert.deepEqual(details,[{ProID:22,EmpID:b===1?7:8,ProType:'serv'}]);log('normal same-ID reissue and change preserves one receipt, no duplicate target queue on exact retry branch '+b);
 const full=await call(endpoint,who,'DELETE',{reason:'QA ordinary service exact refund',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:200}]});
 status(full,200,'ordinary service refund');await waitForBranchQueue(b,5);
 const cash=(await pool.request().input('id',sql.Int,source.id).query("SELECT o.GrandTolal AS Original,r.GrandTolal AS Reverse,o.IsReversed FROM dbo.TblCashMove o JOIN dbo.TblCashMove r ON r.ReversalOfCashMoveId=o.ID WHERE o.invID=@id AND o.invType=N'مبيعات'")).recordset;
 assert.deepEqual(cash,[{Original:200,Reverse:-200,IsReversed:true}]);const after=await snapshot(b);assert.equal(after.invoices,before.invoices-1);assert.equal(after.stock,before.stock);
 const audit=await call('/api/treasury/invoice-correction-audit?day='+today+'&expectedBranchId='+b,who);status(audit,200,'normal refund audit');assert.ok(audit.json.rows.some(r=>r.invoiceId===source.id&&r.disposition==='refund'));log('normal refund reverses exact 200 receipt and recalculates target branch '+b);
}

async function main(){try{pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();await seed();await seedOrdinaryTarget();const firstService=new Map();for(const [mode,u,b] of [['legacy',7,1],['extracted',8,2]]){await boot(mode,'off');firstService.set(b,await proveServiceWidth(u,b,'serv',mode+' target'));for(let i=0;i<30;i++){const q=(await pool.request().input('b',sql.Int,b).query("SELECT Status FROM dbo.TblEmpTargetRecalcRequest WHERE BranchID=@b")).recordset;if(q.length&&q.every(x=>['completed','failed'].includes(x.Status)))break;await new Promise(x=>setTimeout(x,1000));}await stop();}await proveNormalTargetQueue();await proveNormalTargetLedger();for(const [mode,u,b] of [['legacy',7,1],['extracted',8,2]]){await boot(mode,'off');await proveTaggedProductInvoice(u,b,false);await waitForBranchQueue(b,2);await stop();}await proveNormalTargetLedger(200,20);for(const [mode,u,b] of [['legacy',7,1],['extracted',8,2]]){await boot(mode,'off');await proveTaggedProductInvoice(u,b,true);await waitForBranchQueue(b,3);await stop();}await proveNormalTargetLedger(900,90);for(const [mode,u,b] of [['legacy',7,1],['extracted',8,2]]){await boot(mode,'off');await proveNormalReissueAndRefund(u,b,firstService.get(b));await stop();}await proveNormalTargetLedger(700,70);}finally{await stop();if(pool)await pool.close();}}
main().catch(e=>{console.error('SIGNED_ACCOUNTING_FAILED',e);process.exitCode=1;});
