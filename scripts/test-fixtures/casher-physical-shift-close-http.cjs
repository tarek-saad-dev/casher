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
 const payload=Buffer.from(JSON.stringify({UserID:userId,UserName:'QA signed '+userId,UserLevel:[7,8].includes(userId)?'admin':'user',ActiveBranchID:branch,ActiveBranchCode:'QA'+branch,BranchSessionVersion:1,TenantId:tenantId,MembershipId:members[userId],iat:Math.floor(Date.now()/1000)})).toString('base64url');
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


async function proveInvalidPhysicalRows(u,b){
 const who=cookie(u,b),dayId=b*10+2,shiftId=b*10+3;
 const preview=(q)=>call('/api/treasury/reconciliation-preview?'+q+'&expectedBranchId='+b,who);
 const day=(items)=>call('/api/treasury/reconciliation?expectedBranchId='+b,who,'POST',{newDay:today,reconciliations:items,reason:'QA invalid synthetic row'});
 const shift=(items)=>call('/api/treasury/shift-reconciliation?expectedBranchId='+b,who,'POST',{shiftMoveId:shiftId,reconciliations:items,reason:'QA invalid synthetic row'});
 const item=(paymentMethodId,systemAmount,countedAmount)=>({paymentMethodId,systemAmount,countedAmount});
 const noClose=async()=>{const r=(await pool.request().input('b',sql.Int,b).input('d',sql.Int,dayId).input('s',sql.Int,shiftId).query("SELECT (SELECT COUNT(*) FROM dbo.TblTreasuryCloseRecon WHERE BranchID=@b) AS rows,(SELECT Status FROM dbo.TblNewDay WHERE ID=@d) AS dayOpen,(SELECT Status FROM dbo.TblShiftMove WHERE ID=@s) AS shiftOpen")).recordset[0];assert.deepEqual(r,{rows:0,dayOpen:true,shiftOpen:true});};
 const insert=(name,method,amount,dir,dayIdOverride,shiftIdOverride)=>batch("INSERT dbo.TblCashMove(invID,invType,PaymentMethodID,GrandTolal,inOut,Notes,BranchID,BusinessDayID,ShiftMoveID,invDate) VALUES(990000,N'QA_PHYSICAL_GUARD',"+method+","+amount+",N'"+dir+"',N'"+name+"',"+b+","+dayIdOverride+","+shiftIdOverride+",'"+today+"')");
 const clear=()=>batch("DELETE dbo.TblCashMove WHERE BranchID="+b+" AND invType=N'QA_PHYSICAL_GUARD'");
 await insert('unresolved virtual clearing',799,50,'in',dayId,shiftId);
 status(await preview('newDay='+today),409,'day unresolved clearing preview');status(await preview('shiftMoveId='+shiftId),409,'shift unresolved clearing preview');
 status(await day([item(799,50,50)]),409,'day unresolved clearing close');status(await shift([item(799,50,50)]),409,'shift unresolved clearing close');await noClose();
 await insert('balancing virtual clearing',799,50,'out',dayId,shiftId);
 const pd=await preview('newDay='+today),ps=await preview('shiftMoveId='+shiftId);status(pd,200,'balanced virtual day');status(ps,200,'balanced virtual shift');assert.deepEqual(pd.json.paymentMethods,[]);assert.deepEqual(ps.json.paymentMethods,[]);
 status(await day([item(799,0,0)]),400,'day cannot count virtual zero bucket');status(await shift([item(799,0,0)]),400,'shift cannot count virtual zero bucket');await noClose();await clear();
 await insert('exact day foreign shift linkage',1,50,'in',dayId,33);
 status(await preview('newDay='+today),409,'foreign shift linkage in branch-owned exact day preview');
 const badDay=await day([item(1,50,50)]);status(badDay,409,'foreign shift linkage prevents day close');assert.doesNotMatch(String(badDay.json.error),/QA foreign|33/);await noClose();await clear();
 await insert('exact shift foreign day linkage',1,50,'in',32,shiftId);
 status(await preview('shiftMoveId='+shiftId),409,'wrong day linkage in own shift preview');
 const badShift=await shift([item(1,50,50)]);status(badShift,409,'wrong day linkage prevents shift close');assert.doesNotMatch(String(badShift.json.error),/QA foreign|32/);await noClose();await clear();
 console.log('PHYSICAL_GUARD_PASS',JSON.stringify({branch:b,unresolvedClearingBlocked:true,zeroClearingExcluded:true,virtualCannotCount:true,foreignShiftBlocked:true,mismatchedDayBlocked:true,closeRows:0}));
}

async function verifyPhysicalRefund(u,b,mode){
 const who=cookie(u,b),oldShift=b*10+3,newShift=b*10+4,dayId=b*10+2;
 const before=await snapshot(b),payload=saleBody(b===1?7:8);
 const sal=await call('/api/sales',who,'POST',payload);status(sal,201,'physical product checkout');const id=sal.json.invID;
 const rec=(shift)=>pool.request().input('shift',sql.Int,shift).query("SELECT ID,ShiftMoveID,PaymentMethodID,SystemAmount,CountedAmount,VarianceAmount FROM dbo.TblTreasuryCloseRecon WHERE ShiftMoveID=@shift ORDER BY ID").then(r=>r.recordset);
 const preview=async(shift)=>{const q=shift===null?'newDay='+today:'shiftMoveId='+shift;const response=await call('/api/treasury/reconciliation-preview?'+q+'&expectedBranchId='+b,who);status(response,200,'physical preview');assert.equal(response.json.basis,'physical_signed_movements');assert.equal(response.json.branchId,b);assert.equal(response.json.businessDayId,dayId);assert.equal(response.json.shiftMoveId,shift);return response.json.paymentMethods;};
 const closeShift=(shiftMov,items)=>call('/api/treasury/shift-reconciliation?expectedBranchId='+b,who,'POST',{shiftMoveId:shiftMov,reconciliations:items,reason:'QA physical close'});
 const item=(system,count)=>({paymentMethodId:1,systemAmount:system,countedAmount:count});
 const p1=await preview(oldShift);assert.deepEqual(p1.map(x=>[x.paymentMethodId,x.net]),[[1,450]]);
 const closed=await closeShift(oldShift,[item(450,450)]);status(closed,200,'close original shift before refund');
 const oldRecon=await rec(oldShift);assert.equal(oldRecon.length,1);assert.deepEqual([oldRecon[0].SystemAmount,oldRecon[0].CountedAmount,oldRecon[0].VarianceAmount],[450,450,0]);
 await batch("INSERT dbo.TblShiftMove(ID,NewDay,UserID,ShiftID,StartDate,StartTime,EndDate,EndTime,Status,BranchID,BusinessDayID) VALUES("+newShift+",'"+today+"',"+u+",1,'"+today+"',N'12:00',NULL,NULL,1,"+b+","+dayId+");");
 const refund=await call('/api/sales/'+id,who,'DELETE',{reason:'QA actual product refund new shift',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:450}]});
 status(refund,200,'refund on new physical shift');
 assert.deepEqual(await rec(oldShift),oldRecon);
 const cash=(await pool.request().input('id',sql.Int,id).query("SELECT o.GrandTolal AS Original,r.GrandTolal AS Reverse,o.IsReversed,o.ShiftMoveID AS OldShift,r.ShiftMoveID AS NewShift,o.BusinessDayID AS OldDay,r.BusinessDayID AS NewDay,CONVERT(char(10),o.invDate,23) AS OldDate,CONVERT(char(10),r.invDate,23) AS NewDate FROM dbo.TblCashMove o JOIN dbo.TblCashMove r ON r.ReversalOfCashMoveId=o.ID WHERE o.invID=@id AND o.invType=N'مبيعات'")).recordset;
 assert.deepEqual(cash,[{Original:450,Reverse:-450,IsReversed:true,OldShift:oldShift,NewShift:newShift,OldDay:dayId,NewDay:dayId,OldDate:today,NewDate:today}]);
 const old=await preview(oldShift),current=await preview(newShift),day=await preview(null);
 assert.deepEqual(old.map(x=>[x.paymentMethodId,x.net]),[[1,450]]);
 assert.deepEqual(current.map(x=>[x.paymentMethodId,x.net]),[[1,-450]]);
 assert.deepEqual(day.map(x=>[x.paymentMethodId,x.net,x.transactionCount]),[[1,0,2]]);
 for(const q of ['shiftMoveId='+oldShift,'shiftMoveId='+newShift,'newDay='+today]){const effective=await call('/api/treasury/daily-summary?'+q+'&expectedBranchId='+b,who);status(effective,200,'unchanged live financial view');assert.equal(effective.json.summary.grandNet,0);}
 const bad=await closeShift(newShift,[item(0,0)]);status(bad,409,'spoofed zero for actual -450 refund');assert.deepEqual(await rec(newShift),[]);
 status(await closeShift(newShift,[]),409,'cannot omit physical -450 method');assert.deepEqual(await rec(newShift),[]);
 const good=await closeShift(newShift,[item(-450,-450)]);status(good,200,'close actual physical negative refund shift');
 const newRecon=await rec(newShift);assert.equal(newRecon.length,1);assert.deepEqual([newRecon[0].SystemAmount,newRecon[0].CountedAmount,newRecon[0].VarianceAmount],[-450,-450,0]);assert.deepEqual(await rec(oldShift),oldRecon);
 const dayClose=await call('/api/treasury/reconciliation?expectedBranchId='+b,who,'POST',{newDay:today,reconciliations:[item(0,0)],reason:'QA same-day exact physical net'});
 status(dayClose,200,'day net reconciliation 0');assert.equal(dayClose.json.variances[0].systemAmount,0);
 const after=await snapshot(b);assert.equal(after.invoices,before.invoices);assert.equal(after.stock,before.stock);assert.equal(after.earnings,before.earnings+1);assert.equal(after.postings,before.postings+2);assert.equal(after.cash,before.cash+2);
 const records=(await pool.request().input('id',sql.Int,id).query("SELECT p.Kind,l.EntryDirection,l.Amount FROM dbo.ProductTargetLedgerPosting p JOIN dbo.TblEmpLedgerEntry l ON l.ID=p.LedgerEntryID WHERE p.InvID=@id ORDER BY p.PostingID")).recordset;
 assert.deepEqual(records.map(x=>[x.Kind,x.EntryDirection,x.Amount]),[['credit','credit',90],['reversal','debit',90]]);
 console.log('PHYSICAL_RECON_PASS',JSON.stringify({mode,branch:b,oldPreview:450,oldPersisted:450,newPreview:-450,newPersisted:-450,dayNet:0,liveFinancialNet:0,cashRows:2,targetCredit:90,targetReverse:90,stockRestored:true,datesPreserved:true}));
}
async function main(){try{
 pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();
 await seed();
 await batch("UPDATE dbo.TblUser SET UserLevel=N'admin' WHERE UserID IN (7,8); INSERT dbo.TblPaymentMethods VALUES(799,'"+tenant+"',N'QA virtual clearing'); CREATE TABLE dbo.TblTreasuryCloseRecon(ID int IDENTITY PRIMARY KEY,NewDay int,ShiftMoveID int NULL,PaymentMethodID int NULL,SystemAmount decimal(18,2),CountedAmount decimal(18,2),Notes nvarchar(400),ClosedByUserID int,BranchID int,IsActive bit default 1,ClosedAt datetime2 default SYSUTCDATETIME(),VarianceAmount AS CountedAmount-SystemAmount)");
 for(const [mode,u,b] of [['legacy',7,1],['extracted',8,2]]){await boot(mode);await proveInvalidPhysicalRows(u,b);await verifyPhysicalRefund(u,b,mode);await stop();}
 }finally{await stop();if(pool)await pool.close();}}
main().catch(e=>{console.error('PHYSICAL_ACCOUNTING_FAILED',e);process.exitCode=1});
