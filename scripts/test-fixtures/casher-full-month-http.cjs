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
const os=require('node:os'),clockDir=fs.mkdtempSync(path.join(os.tmpdir(),'casher-month-qa-')),clockFile=path.join(clockDir,'clock.txt');
const wall=new Date(),first=new Date(Date.UTC(wall.getUTCFullYear(),wall.getUTCMonth()-1,1,12)),end=new Date(Date.UTC(wall.getUTCFullYear(),wall.getUTCMonth(),0,12));
const sourceMonth=first.toISOString().slice(0,7),destinationMonth=new Date(Date.UTC(wall.getUTCFullYear(),wall.getUTCMonth(),1,12)).toISOString().slice(0,7);
const numberDays=end.getUTCDate();
let today=first.toISOString().slice(0,10);
const setClock=d=>{today=d;fs.writeFileSync(clockFile+'.tmp',JSON.stringify({date:d+'T12:00:00Z',anchor:Date.now()}));fs.renameSync(clockFile+'.tmp',clockFile);};
setClock(today);
let pool,child;
async function batch(s){await pool.request().batch(s);}
async function migrate(file){for(const b of fs.readFileSync(file,'utf8').split(/^GO\s*$/im))if(b.trim())await batch(b);}
function cookie(userId,branch,tenantId=tenant){
 const payload=Buffer.from(JSON.stringify({UserID:userId,UserName:'QA signed '+userId,UserLevel:'user',ActiveBranchID:branch,ActiveBranchCode:'QA'+branch,BranchSessionVersion:1,TenantId:tenantId,MembershipId:members[userId],iat:Math.floor(Date.parse(today+'T12:00:00Z')/1000)})).toString('base64url');
 return 'pos_session='+payload+'.'+createHmac('sha256',secret).update(payload).digest('base64url');
}
async function call(endpoint,who,method='GET',body,moreHeaders={}){
 const r=await fetch('http://127.0.0.1:5599'+endpoint,{method,headers:{'content-type':'application/json',...(who?{cookie:who}:{}),...moreHeaders},redirect:'manual',...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(120000)});
 const raw=await r.text();let json;try{json=JSON.parse(raw)}catch{json={};}
 return {status:r.status,json,cache:r.headers.get('cache-control')};
}
function status(r,n,label){if(r.status!==n)throw Error(label+' HTTP '+r.status+' '+JSON.stringify(r.json).slice(0,300));}
function denied(r,label){assert.ok([401,403,404].includes(r.status),label+' expected denial; got '+r.status);}
function log(label){console.log('SIGNED_HTTP_PASS '+label);}
async function boot(mode,release='approved'){
 const env={PATH:process.env.PATH,HOME:process.env.HOME,CI:'true',NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',CASHER_SIGNED_NETWORK_NONE:'1',CASHER_QA_CLOCK_FILE:clockFile,NODE_OPTIONS:'--require='+path.resolve('scripts/test-fixtures/casher-month-qa-clock.cjs'),SESSION_COOKIE_SECURE:'false',SESSION_SECRET:secret,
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
 ALTER TABLE dbo.TblinvServDetail ALTER COLUMN ProType nvarchar(20) NULL;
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
 await batch('INSERT dbo.TblBranchInventory(BranchID,ProID,QtyOnHand) VALUES(1,100,100),(2,100,100)');
 await migrate('db/migrations/create-tbl-emp-ledger-entry.sql'); await batch('ALTER TABLE dbo.TblEmpLedgerEntry ADD BranchID int NOT NULL DEFAULT(1)');
 await migrate('db/migrations/add-employee-ledger-advance-repayment-reason.sql');await migrate('db/migrations/add-emp-ledger-entry-active-ref-unique.sql');
 for(const file of ['docs/product-target-draft/apply-product-target-earning.sql','db/migrations/proposed-product-target-ledger.sql','db/migrations/proposed-product-target-correction-link.sql','db/migrations/proposed-product-target-claim-rollover.sql','db/migrations/check-product-target-readiness.sql'])await migrate(file);
 console.log('SIGNED_FIXTURE_SCHEMA_READY');
}

const totals={1:{cash:0,services:0,products:0,productCount:0,earned:0,cogs:0,ordinary:100000,productPaid:0},2:{cash:0,services:0,products:0,productCount:0,earned:0,cogs:0,ordinary:50000,productPaid:0}};
const rows=[];
const minor=n=>Math.round(Number(n)*100);
async function query(q){return (await pool.request().query(q)).recordset;}
async function monthSeed(){
 await batch("IF COL_LENGTH('dbo.TblCashMove','EmpID') IS NULL ALTER TABLE dbo.TblCashMove ADD EmpID int NULL");
 await batch("IF OBJECT_ID(N'dbo.TblEmpBranchWorkDayClose',N'U') IS NULL CREATE TABLE dbo.TblEmpBranchWorkDayClose(BranchID int,WorkDate date,State nvarchar(20),PRIMARY KEY(BranchID,WorkDate))");
 await batch("INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(201,'"+tenant+"',N'ايرادات',N'تمويل من موظف'),(202,'"+tenant+"',N'ايرادات',N'تبس')");
 await batch("INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES(7,2,0,1,1,'2020-01-01')");
 await batch("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,Notes,IsVoided,CreatedByUserID) VALUES(1,7,'"+today+"',N'credit',N'monthly_salary',1000,'"+sourceMonth+"',N'FixtureOpeningSalary',101,N'synthetic opening entitlement',0,7),(2,8,'"+today+"',N'credit',N'monthly_salary',500,'"+sourceMonth+"',N'FixtureOpeningSalary',102,N'synthetic opening entitlement',0,8)");
 // Schema and preexisting entitlements are test fixture inputs, not a payroll writer proof.
 console.log('MONTH_FIXTURE_OPENING_INPUTS 1000,500; actual app payroll workflow validated separately');
}
async function setupDay(dayIndex){
 const stamp=new Date(first.getTime()+dayIndex*86400000).toISOString().slice(0,10);
 setClock(stamp);
 if(dayIndex===0)return;
 const d=500+dayIndex*10,s=d+5;
 await batch("UPDATE dbo.TblShiftMove SET Status=0,EndDate=NewDay,EndTime='23:59' WHERE Status=1 AND BranchID IN (1,2); UPDATE dbo.TblNewDay SET Status=0 WHERE Status=1 AND BranchID IN (1,2); INSERT dbo.TblNewDay VALUES("+d+",'"+stamp+"',1,1),("+(d+1)+",'"+stamp+"',1,2); INSERT dbo.TblShiftMove VALUES("+s+",'"+stamp+"',7,1,'"+stamp+"','00:00',NULL,NULL,1,1,"+d+"),("+(s+1)+",'"+stamp+"',8,1,'"+stamp+"','00:00',NULL,NULL,1,2,"+(d+1)+")");
}
const productBody=emp=>({requestId:randomUUID(),clientId:7,items:[{proId:100,empId:0,sPrice:500,qty:1,dis:0,disVal:0,bonus:0,notes:'QA'}],dis:10,grandTotal:450,payCash:450,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:450}],paymentMethodId:1,notes:'full month product',productSellerEmpId:emp});
const serviceBody=(emp,price)=>({requestId:randomUUID(),clientId:7,items:[{proId:39,empId:emp,sPrice:price,qty:1,dis:0,disVal:0,bonus:0,notes:'QA'}],dis:0,grandTotal:price,payCash:price,payVisa:0,paymentAllocations:[{paymentMethodId:1,amount:price}],paymentMethodId:1,notes:'full month service'});
async function sale(who,body,label){const r=await call('/api/sales',who,'POST',body);status(r,201,label);assert.ok(Number.isSafeInteger(r.json.invID));return r.json.invID;}
async function ledger(who,b,emp,month,expected){
 const r=await call('/api/admin/hr/employee-ledger?branchId='+b+'&empId='+emp+'&month='+month,who);status(r,200,'signed ledger branch '+b+' '+month);
 assert.equal(minor(r.json.balance),expected,'ledger balance '+b+' '+month);
}
async function sqlCash(b,start,finish){
 const a=await query("SELECT COALESCE(SUM(CASE WHEN inOut=N'in' THEN GrandTolal WHEN inOut=N'out' THEN -GrandTolal ELSE 0 END),0) net FROM dbo.TblCashMove WHERE BranchID="+b+" AND invDate BETWEEN '"+start+"' AND '"+finish+"'");
 return minor(a[0].net);
}
async function treasury(who,b,start,finish,expected){
 assert.equal(await sqlCash(b,start,finish),expected,'raw cash signed net '+b);
 const r=await call('/api/treasury/daily-summary?dateFrom='+start+'&dateTo='+finish+'&expectedBranchId='+b+'&includeMovementTotals=1',who);status(r,200,'signed treasury '+b);
 assert.equal(minor(r.json.summary.grandNet),expected,'treasury report net '+b);
}
async function productDashboard(who,b){
 const t=totals[b],[y,m]=sourceMonth.split('-');
 const r=await call('/api/reports/monthly/products?year='+y+'&month='+Number(m)+'&expectedBranchId='+b,who);status(r,200,'dashboard branch '+b);
 assert.equal(minor(r.json.total),t.products);assert.equal(r.json.invoiceCount,t.productCount);
 const p=r.json.dashboard.target;assert.equal(p.status,'verified');assert.equal(p.earnedMinor,t.earned);assert.equal(p.costMinor,t.cogs);assert.equal(p.profitMinor,t.products-t.earned-t.cogs);assert.equal(p.paid.paidMinor,t.productPaid);
 console.log('MONTH_PRODUCT_REPORT',b,JSON.stringify(t));
}
async function ordinaryWithdrawal(who,b,emp,amount){
 const payload={expINID:emp===7?110:120,paymentMethodId:1,amount,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:emp,expectedBranchId:b,purpose:'ordinary'}};
 const r=await call('/api/expenses',who,'POST',payload);status(r,201,'ordinary withdrawal');assert.equal(r.json.ledgerDualWrite,true);
 const again=await call('/api/expenses',who,'POST',payload);status(again,200,'ordinary withdrawal replay');assert.equal(again.json.cashMoveId,r.json.cashMoveId);
 const v=await query("SELECT COUNT(*) n FROM dbo.TblEmpLedgerEntry WHERE EmpID="+emp+" AND BranchID="+b+" AND CashMoveID="+r.json.cashMoveId+" AND EntryDirection=N'debit' AND Amount="+amount+" AND IsVoided=0");
 assert.equal(v[0].n,1);
}
async function deduct(who,b,emp,amount) {
 const before=await sqlCash(b,today,today);const p={employeeId:emp,entryDate:today,amount,notes:'synthetic noncash payroll correction'};
 const key=randomUUID();const first=await call('/api/deductions',who,'POST',p,{'idempotency-key':key});status(first,201,'noncash deduction');
 const retry=await call('/api/deductions',who,'POST',p,{'idempotency-key':key});status(retry,200,'noncash deduction replay');assert.equal(await sqlCash(b,today,today),before);
}
async function rolloverOrdinary(who,b,emp,amount){
 const before=await query('SELECT COUNT(*) n FROM dbo.TblCashMove');
 const endpoint='/api/admin/hr/employee-ledger/month-carryover';
 const p=await call(endpoint+'?empId='+emp+'&branchId='+b+'&sourceMonth='+sourceMonth+'&destinationMonth='+destinationMonth+'&purpose=ordinary&amount='+amount,who);
 status(p,200,'ordinary rollover preview');
 const expectedBefore=totals[b].ordinary+totals[b].earned-totals[b].productPaid;
 assert.equal(minor(p.json.sourceBalance),expectedBefore);assert.equal(p.json.destinationBalance,0);
 const body={empId:emp,branchId:b,purpose:'ordinary',sourceMonth,destinationMonth,amount,expectedSourceBalance:p.json.sourceBalance,expectedDestinationBalance:0,requestKey:randomUUID()};
 const moved=await call(endpoint,who,'POST',body);status(moved,201,'ordinary rollover');status(await call(endpoint,who,'POST',body),200,'ordinary rollover duplicate');
 assert.deepEqual(await query('SELECT COUNT(*) n FROM dbo.TblCashMove'),before);
 await ledger(who,b,emp,sourceMonth,expectedBefore-minor(amount));
 await ledger(who,b,emp,destinationMonth,minor(amount));
 console.log('MONTH_CARRYOVER_PASS',b,amount);
}
async function mainMonth(){
 try{
  pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();
  await seed();await monthSeed();await boot('legacy');
  for(let i=0;i<numberDays;i++){
   await setupDay(i);
   for(const [b,u,emp] of [[1,7,7],[2,8,8]]){
    const who=cookie(u,b),t=totals[b],price=200+(i%7)*3+b;let daily=minor(price);
    const body=serviceBody(emp,price);const id=await sale(who,body,'service '+b+' '+today);
    t.cash+=daily;t.services+=daily;
    if(i%5===0){const p=productBody(emp);const pi=await sale(who,p,'product '+b+' '+today);
      const replay=await call('/api/sales',who,'POST',p);status(replay,200,'product retry');assert.equal(replay.json.invID,pi);
      daily+=45000;t.cash+=45000;t.products+=45000;t.productCount++;t.earned+=9000;t.cogs+=25000;
      const e=await query("SELECT NetMinor,EarnedMinor,ProvenCogsMinor FROM dbo.ProductTargetEarning WHERE InvID="+pi+" AND BranchID="+b);
      assert.deepEqual(e.map(x=>[Number(x.NetMinor),Number(x.EarnedMinor),Number(x.ProvenCogsMinor)]),[[45000,9000,25000]]);
    }
    if(i===9){await ordinaryWithdrawal(who,b,emp,40);daily-=4000;t.cash-=4000;t.ordinary-=4000;}
    if(i===14){await deduct(who,b,emp,15);t.ordinary-=1500;}
    if(i===20){
      const p=productBody(emp);const id=await sale(who,p,'refundable product');
      status(await call('/api/sales/'+id,who,'DELETE',{reason:'Full month QA confirmed refund',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:450}]}),200,'same day full product refund');
      const r=await query("SELECT p.Kind,l.Amount,l.EntryDirection FROM dbo.ProductTargetLedgerPosting p JOIN dbo.TblEmpLedgerEntry l ON l.ID=p.LedgerEntryID WHERE p.InvID="+id+" AND p.BranchID="+b+" ORDER BY p.PostingID");
      assert.deepEqual(r.map(x=>[x.Kind,minor(x.Amount),x.EntryDirection]),[['credit',9000,'credit'],['reversal',9000,'debit']]);
    }
    await treasury(who,b,today,today,daily);rows.push({date:today,branch:b,expectedCashMinor:daily});
   }
   console.log('MONTH_DAY_PASS',today,JSON.stringify(rows.slice(-2)));
  }
  const start=sourceMonth+'-01',finish=end.toISOString().slice(0,10);
  for(const [b,u,emp] of [[1,7,7],[2,8,8]]){
   const t=totals[b],who=cookie(u,b);
   await treasury(who,b,start,finish,t.cash);
   await ledger(who,b,emp,sourceMonth,t.ordinary+t.earned-t.productPaid);
   await productDashboard(who,b);
   await rolloverOrdinary(who,b,emp,t.ordinary/100);
  }
  setClock(destinationMonth+'-01');
  for(const [b,u,emp] of [[1,7,7],[2,8,8]]){
   const r=await call('/api/treasury/daily-summary?dateFrom='+destinationMonth+'-01&dateTo='+destinationMonth+'-01&expectedBranchId='+b+'&includeEmployeeFundingOpening=1',cookie(u,b));status(r,200,'next month treasury');
   assert.equal(minor(r.json.summary.grandNet),0);await ledger(cookie(u,b),b,emp,destinationMonth,totals[b].ordinary);
   console.log('MONTH_NEXT_PERIOD_PASS',b,JSON.stringify(r.json.monthlyEmployeeFundingOpening??null));
  }
  // Daily status is synthetic fixture setup, not proof of actual close/open endpoints.
  console.log('MONTH_FULL_ACCOUNTING_PASS',JSON.stringify({sourceMonth,days:numberDays,branches:2,dayBranchAssertions:rows.length,totals,scope:'actual signed HTTP and SQL; fixture-controlled calendar/shift and opening salary inputs'}));
 }finally{await stop();if(pool)await pool.close();fs.rmSync(clockDir,{recursive:true,force:true});}
}

async function mainRetry(){
 try{
  pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();
  await seed();await monthSeed();await boot('legacy');
  const who=cookie(12,4),defects=[];
  for(const entry of [
   {kind:'funding',reason:'employee_funding',endpoint:'/api/admin/hr/employee-ledger/employee-funding',amount:75,body:{empId:10,amount:75,date:today,paymentMethodId:1,notes:'one retry probe'}},
   {kind:'tip',reason:'tip',endpoint:'/api/pos/tips',amount:15,body:{empId:10,invoiceTotal:200,amountPaid:215,paymentMethodId:1}}
  ]){
   const {kind,reason,endpoint,amount,body}=entry,key=randomUUID(),payload={...body,idempotencyKey:key};
   const count=async()=>{const r=await query("SELECT COUNT(*) n,COALESCE(SUM(l.Amount),0) amount,COUNT(DISTINCT l.CashMoveID) distinctCash FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblCashMove c ON c.ID=l.CashMoveID WHERE l.EmpID=10 AND l.BranchID=4 AND l.EntryReason=N'"+reason+"' AND l.IsVoided=0 AND c.BranchID=4 AND c.inOut=N'in'");return {n:r[0].n,amountMinor:minor(r[0].amount),distinctCash:r[0].distinctCash};};
   assert.deepEqual(await count(),{n:0,amountMinor:0,distinctCash:0});
   const first=await call(endpoint,who,'POST',payload,{'idempotency-key':key});
   const firstEvidence=await count();
   console.log('RETRY_PROBE_FIRST',kind,JSON.stringify({status:first.status,evidence:firstEvidence}));
   if(first.status!==201||firstEvidence.n!==1||firstEvidence.amountMinor!==minor(amount)||firstEvidence.distinctCash!==1){defects.push(kind+' first post could not be proved');continue;}
   const second=await call(endpoint,who,'POST',payload,{'idempotency-key':key}),after=await count();
   const passed=after.n===1&&after.amountMinor===minor(amount)&&after.distinctCash===1;
   console.log('RETRY_PROBE_RESULT',kind,JSON.stringify({first: first.status, second:second.status, expectedMinor:minor(amount),actual:after,passed}));
   if(!passed)defects.push(kind+' duplicate or inconsistent retry');
  }
  assert.deepEqual(defects,[],'same-request cash + ledger exactly once');
 }finally{await stop();if(pool)await pool.close();fs.rmSync(clockDir,{recursive:true,force:true});}
}
(process.argv.includes('retry')?mainRetry():mainMonth()).catch(e=>{console.error('MONTH_ACCOUNTING_FAILED',e);process.exitCode=1});
