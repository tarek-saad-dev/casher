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
async function boot(mode,release='approved',classification=false){
 const env={PATH:process.env.PATH,HOME:process.env.HOME,CI:'true',NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',SESSION_COOKIE_SECURE:'false',SESSION_SECRET:secret,
  DB_SERVER:'127.0.0.1',DB_PORT:'1433',DB_DATABASE:'last132_agent',DB_USER:'drvo_agent',DB_PASSWORD:password,DB_ENCRYPT:'false',DB_TRUST_SERVER_CERTIFICATE:'true',
  CLOUD_DB_SERVER:'127.0.0.1',CLOUD_DB_PORT:'1433',CLOUD_DB_NAME:'last132_agent',CLOUD_DB_USER:'drvo_agent',CLOUD_DB_PASSWORD:password,CLOUD_DB_ENCRYPT:'false',CLOUD_DB_TRUST_CERT:'true',
  FINANCIAL_REPORT_CLASSIFICATION_ENABLED:classification?'true':'false',HAWAI_DB_CLASS:'isolated',DRVO_FORCE_POS_PATH:mode,DRVO_FORCE_POS_SALE_TREASURY_PATH:'legacy',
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

async function reportSeed(){
 await batch(`
 IF COL_LENGTH('dbo.TblCashMove','EmpID') IS NULL ALTER TABLE dbo.TblCashMove ADD EmpID int NULL;
 IF COL_LENGTH('dbo.TblCashMove','IsEmployeePayrollIncome') IS NULL ALTER TABLE dbo.TblCashMove ADD IsEmployeePayrollIncome bit NULL;
 IF COL_LENGTH('dbo.TblCashMove','IsPayrollDeduction') IS NULL ALTER TABLE dbo.TblCashMove ADD IsPayrollDeduction bit NULL;
 IF COL_LENGTH('dbo.TblinvServDetail','ID') IS NULL ALTER TABLE dbo.TblinvServDetail ADD ID int IDENTITY(1,1);
 CREATE TABLE dbo.TblBranchPartnerShare(BranchPartnerShareID int IDENTITY PRIMARY KEY,BranchID int,PartnerUserID int NULL,PartnerCode nvarchar(32),PartnerName nvarchar(100),SharePercent decimal(9,6),EffectiveFrom date,EffectiveTo date NULL,IsActive bit,Notes nvarchar(100) NULL);
 INSERT dbo.TblBranchPartnerShare(BranchID,PartnerCode,PartnerName,SharePercent,EffectiveFrom,IsActive)
 SELECT BranchID,N'P',N'QA Partner',100,'2026-01-01',1 FROM dbo.TblBranch;
 INSERT dbo.TblSystemPages VALUES(6,N'reports.monthly',N'/reports/monthly',N'roles',1),(7,N'reports.partners.real',N'/admin/reports/partners-real',N'roles',1);
 INSERT dbo.TblPageRoleAccess VALUES(6,1,1),(7,1,1);
 INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(201,'${tenant}',N'ايرادات',N'تمويل موظف'),(202,'${other}',N'ايرادات',N'تمويل موظف');
 `);
 await batch(`
 INSERT dbo.TblCashMove(invID,invType,BranchID,BusinessDayID,ShiftMoveID,invDate,invTime,PaymentMethodID,GrandTolal,inOut,IsReversed,ExpINID,EmpID,IsEmployeePayrollIncome)
 VALUES(10001,N'ايرادات',1,12,13,'${today}',N'12:00',1,100,N'in',0,201,7,1),
       (10002,N'ايرادات',3,32,33,'${today}',N'12:00',1,9876,N'in',0,202,9,1);
 INSERT dbo.TblEmpLedgerEntry(EmpID,BranchID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,CashMoveID)
 SELECT EmpID,BranchID,invDate,N'credit',N'employee_funding',GrandTolal,CONVERT(nvarchar(7),invDate,126),N'TblCashMove',ID,ID
 FROM dbo.TblCashMove WHERE invID IN(10001,10002);
 `);
}
async function verifyReports(){
 const [year,month]=today.split('-'), query='?year='+year+'&month='+Number(month);
 const monthly='/api/reports/monthly'+query, partners='/api/admin/reports/partners'+query;
 const who=cookie(7,1), foreign=cookie(10,3,other);
 const own=await call(monthly,who);status(own,200,'funding-only report');
 assert.deepEqual([own.json.totalRevenue,own.json.totalExpenses,own.json.netProfit],[0,-100,100]);
 assert.deepEqual(own.json.reportMetrics,{legacyBasis:'cash-derived',cashMovement:{incoming:100,outgoing:0,net:100},classifiedProfit:null});
 const proof=(await pool.request().query("SELECT COUNT(*) AS count, SUM(Amount) AS credit FROM dbo.TblEmpLedgerEntry WHERE BranchID=1 AND EntryReason=N'employee_funding' AND EntryDirection=N'credit' AND IsVoided=0")).recordset[0];
 assert.deepEqual(proof,{count:1,credit:100});
 console.log('ACTUAL_EXPLICIT_METRICS_PASS: cash receipt 100, employee liability credit 100, legacy fields retained, classifiedProfit null (no false distribution)');
 const ownPartner=await call(partners,who);status(ownPartner,200,'partner report funding-only');
 assert.deepEqual([ownPartner.json.summary.totalRevenue,ownPartner.json.summary.operatingNet],[0,0]);
 log('funding-only partner profit independently zero; monthly legacy headline discrepancy reproduced by signed real SQL');
 let all=await call(monthly+'&scope=all',who);status(all,200,'all own branches despite independent tenant');
 assert.deepEqual(all.json.branches.map(x=>x.branchId).sort(),[1,2,4]);
 assert.equal(all.json.consolidated.netProfit,100);
 assert.deepEqual(all.json.consolidated.reportMetrics,{legacyBasis:'cash-derived',cashMovement:{incoming:100,outgoing:0,net:100},classifiedProfit:null});
 const otherReport=await call(monthly,foreign);status(otherReport,200,'independent foreign tenant own report');
 assert.equal(otherReport.json.netProfit,9876);
 denied(await call(monthly+'&branchId=3',who),'foreign branch before multi-membership');
 denied(await call(monthly+'&scope=all',cookie(8,2)),'incomplete own tenant branch grants');
 await batch(`
 INSERT dbo.TenantMembership VALUES(NEWID(),'${other}',7),(NEWID(),'${other}',9);
 INSERT dbo.TblUserBranchAccess(UserID,BranchID,IsDefault,CanOperate,CanViewReports,CanSwitch,IsActive,ValidFrom)
 VALUES(7,3,0,1,1,1,1,'2020-01-01'),(9,3,0,0,1,1,1,'2020-01-01');
 `);
 all=await call(monthly+'&scope=all',who);status(all,200,'own all branches after multi-membership');
 assert.deepEqual(all.json.branches.map(x=>x.branchId).sort(),[1,2,4]);
 assert.equal(all.json.consolidated.netProfit,100);
 const cross=await call(monthly+'&branchId=3',who);status(cross,404,'multi-membership cannot query foreign-to-session branch');
 const crossPartner=await call(partners+'&branchId=3',who);status(crossPartner,404,'staff partner report current tenant');
 const partnerOnly=await call('/api/admin/reports/partners?year=2026&month=6&branchId=3',cookie(9,1));status(partnerOnly,404,'partner-only multi-membership current tenant');
 const allPartners=await call(partners+'&scope=all',who);status(allPartners,200,'all own partners');
 assert.deepEqual(allPartners.json.branches.map(x=>x.branchId).sort(),[1,2,4]);assert.equal(allPartners.json.consolidated.operatingNet,0);
 log('signed real SQL monthly and partner reports: own all branches, incomplete grant denial, foreign membership isolation, current tenant branch 404');
}

async function verifyClassification(){
 const [year,month]=today.split('-'), endpoint='/api/reports/monthly?year='+year+'&month='+Number(month),who=cookie(7,1);
 let r=await call(endpoint,who);status(r,200,'classified funding-only report');
 assert.equal(r.json.netProfit,100);
 assert.equal(r.json.classificationEnabled,true);
 assert.deepEqual(r.json.reportMetrics,{legacyBasis:'cash-derived',cashMovement:{incoming:100,outgoing:0,net:100},classifiedProfit:{revenue:0,expenses:0,net:0}});
 console.log('ACTUAL_CLASSIFIED_METRICS_PASS: funding-only cash +100; classified profit 0 and legacy compatibility +100');

 await batch(`
 INSERT dbo.TblCashMove(invID,invType,BranchID,BusinessDayID,ShiftMoveID,invDate,invTime,PaymentMethodID,GrandTolal,inOut,IsReversed)
 VALUES(10006,N'QA_UNKNOWN',1,12,13,'${today}',N'12:00',1,0,N'in',0);
 `);
 r=await call(endpoint,who);status(r,200,'one zero unknown');
 assert.equal(r.json.classifiedTotals.uncategorizedCashIn,0);
 assert.equal(r.json.classificationBreakdown.find(x=>x.bucket==='uncategorizedCashIn').transactionCount,1);
 assert.equal(r.json.reportMetrics.classifiedProfit,null);
 log('zero-value unknown transaction withholds estimate');
 await batch(`
 INSERT dbo.TblCashMove(invID,invType,BranchID,BusinessDayID,ShiftMoveID,invDate,invTime,PaymentMethodID,GrandTolal,inOut,IsReversed)
 VALUES(10004,N'QA_UNKNOWN',1,12,13,'${today}',N'12:00',1,100,N'in',0),
       (10005,N'QA_UNKNOWN',1,12,13,'${today}',N'12:00',1,-100,N'in',0);
 `);
 r=await call(endpoint,who);status(r,200,'canceling unknowns');
 assert.equal(r.json.classifiedTotals.uncategorizedCashIn,0);
 assert.equal(r.json.classificationBreakdown.find(x=>x.bucket==='uncategorizedCashIn').transactionCount,3);
 assert.equal(r.json.reportMetrics.cashMovement.incoming,100);
 assert.equal(r.json.reportMetrics.classifiedProfit,null);
 log('unknown +100/-100 and zero net to 0 but 3 actual rows withhold estimate');
 await batch(`
 INSERT dbo.TblCashMove(invID,invType,BranchID,BusinessDayID,ShiftMoveID,invDate,invTime,PaymentMethodID,GrandTolal,inOut,IsReversed)
 VALUES(10003,N'QA_UNKNOWN',1,12,13,'${today}',N'12:00',1,1,N'in',0);
 `);
 r=await call(endpoint,who);status(r,200,'unclassified motion report');assert.equal(r.json.classifiedTotals.uncategorizedCashIn,1);
 assert.deepEqual(r.json.reportMetrics.cashMovement,{incoming:101,outgoing:0,net:101});
 assert.equal(r.json.reportMetrics.classifiedProfit,null);
 log('unclassified movement withholds P&L/distribution while retaining real cash');
 await batch(`
 DELETE dbo.TblCashMove WHERE invID IN(10003,10004,10005,10006);
 INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,GrandTotal,Payment,PayCash,PaymentMethodID,invDate,invTime,SubTotal,Dis,DisVal,UserID,BusinessDayID,ShiftMoveID)
 VALUES(10020,N'مبيعات',7,1,90,90,90,1,'${today}',N'12:00',100,10,10,7,12,13);
 INSERT dbo.TblinvServDetail(invID,invType,ProID,EmpID,SPrice,SPriceAfterDis,Qty,SValue,DisVal,ProType)
 VALUES(10020,N'مبيعات',100,7,100,100,1,100,0,N'service');
 `);
 r=await call(endpoint,who);status(r,200,'header-discounted service invoice');
 assert.equal(r.json.totalRevenue,100);
 assert.equal(r.json.classifiedTotals.salesRevenue,100); // compatibility-only classifier estimate
 assert.equal(r.json.classifiedTotals.uncategorizedCashIn,0);
 assert.equal(r.json.reportMetrics.cashMovement.incoming,190);
 assert.equal(r.json.reportMetrics.classifiedProfit,null);
 const proof=(await pool.request().query('SELECT GrandTotal,DisVal FROM dbo.TblinvServHead WHERE invID=10020')).recordset[0];
 assert.deepEqual(proof,{GrandTotal:90,DisVal:10});
 log('actual header net 90, legacy employee-line 100, signed monthly report withholds estimate and preserves cash/legacy fields');

}

async function main(){try{pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();await seed();await reportSeed();await boot('legacy');await verifyReports();await stop();await boot('legacy','approved',true);await verifyClassification();console.log('SIGNED_ACCOUNTING_REPORT_SCOPE_AND_CASH_PROFIT_PASS');}finally{await stop();if(pool)await pool.close();}}
main().catch(e=>{console.error('SIGNED_REPORT_TEST_FAILED',e);process.exitCode=1;});
