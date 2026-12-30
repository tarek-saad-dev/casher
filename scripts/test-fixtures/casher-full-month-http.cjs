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
const wall=new Date(),previous=new Date(Date.UTC(wall.getUTCFullYear(),wall.getUTCMonth()-1,1,12)),first=new Date(Math.max(previous.getTime(),Date.UTC(2026,11,1,12))),end=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0,12));
const sourceMonth=first.toISOString().slice(0,7),destinationMonth=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,1,12)).toISOString().slice(0,7);
const numberDays=end.getUTCDate();
let today=first.toISOString().slice(0,10);
const setClock=d=>{today=d;fs.writeFileSync(clockFile+'.tmp',JSON.stringify({date:d+'T12:00:00Z',anchor:Date.now()}));fs.renameSync(clockFile+'.tmp',clockFile);};
setClock(today);
let pool,child;
async function batch(s){await pool.request().batch(s);}
async function migrate(file){for(const b of fs.readFileSync(file,'utf8').split(/^GO\s*$/im))if(b.trim())await batch(b);}
function cookie(userId,branch,tenantId=tenant){
 const payload=Buffer.from(JSON.stringify({UserID:userId,UserName:'QA signed '+userId,UserLevel:[7,8].includes(userId)?'admin':'user',ActiveBranchID:branch,ActiveBranchCode:'QA'+branch,BranchSessionVersion:1,TenantId:tenantId,MembershipId:members[userId],iat:Math.floor((process.argv.some(x=>x==='retry'||x==='recon')?Date.now():Date.parse(today+'T12:00:00Z'))/1000)})).toString('base64url');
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
 const env={PATH:process.env.PATH,HOME:process.env.HOME,CI:'true',NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',CASHER_SIGNED_NETWORK_NONE:'1',CASHER_QA_CLOCK_FILE:clockFile,...(process.argv.some(x=>x==='retry'||x==='recon')?{}:{NODE_OPTIONS:'--require='+path.resolve('scripts/test-fixtures/casher-month-qa-clock.cjs')}),SESSION_COOKIE_SECURE:'false',SESSION_SECRET:secret,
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
 UPDATE dbo.TblUser SET UserLevel=N'admin' WHERE UserID=7;
 INSERT dbo.TblUser(UserID,UserName,UserLevel) VALUES(8,N'QA staff 2',N'admin'),(9,N'QA partner',N'user'),(10,N'QA foreign',N'user'),(11,N'QA cashier',N'user'),(12,N'QA other branch',N'user');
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
 CREATE TABLE dbo.TblNewDay(ID int IDENTITY PRIMARY KEY,NewDay date,Status bit,BranchID int); SET IDENTITY_INSERT dbo.TblNewDay ON; INSERT dbo.TblNewDay(ID,NewDay,Status,BranchID) VALUES(12,'${today}',1,1),(22,'${today}',1,2),(32,'${today}',1,3),(42,'${today}',1,4);SET IDENTITY_INSERT dbo.TblNewDay OFF;
 CREATE TABLE dbo.TblShiftMove(ID int IDENTITY PRIMARY KEY,NewDay date,UserID int,ShiftID int,StartDate date,StartTime nvarchar(10),EndDate date NULL,EndTime nvarchar(50) NULL,Status bit,BranchID int,BusinessDayID int);
 SET IDENTITY_INSERT dbo.TblShiftMove ON; INSERT dbo.TblShiftMove(ID,NewDay,UserID,ShiftID,StartDate,StartTime,EndDate,EndTime,Status,BranchID,BusinessDayID) VALUES(13,'${today}',7,1,'${today}','00:00',NULL,NULL,1,1,12),(23,'${today}',8,1,'${today}','00:00',NULL,NULL,1,2,22),(33,'${today}',10,1,'${today}','00:00',NULL,NULL,1,3,32),(43,'${today}',12,1,'${today}','00:00',NULL,NULL,1,4,42);SET IDENTITY_INSERT dbo.TblShiftMove OFF;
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
async function monthSeed(seedHistoricalOpening=true){
 await batch("CREATE VIEW dbo.vw_EmpLedgerGlobalBalance AS SELECT EmpID,SUM(CASE WHEN IsVoided=0 AND EntryDirection=N'credit' THEN Amount WHEN IsVoided=0 AND EntryDirection=N'debit' THEN -Amount ELSE 0 END) Balance FROM dbo.TblEmpLedgerEntry GROUP BY EmpID");
 await batch("IF COL_LENGTH('dbo.TblClient','Phone') IS NULL ALTER TABLE dbo.TblClient ADD Phone nvarchar(30) NULL;IF COL_LENGTH('dbo.TblEmp','Mobile') IS NULL ALTER TABLE dbo.TblEmp ADD Mobile nvarchar(30) NULL");
 await batch("IF COL_LENGTH('dbo.TblCashMove','EmpID') IS NULL ALTER TABLE dbo.TblCashMove ADD EmpID int NULL; ALTER TABLE dbo.TblCashMove ALTER COLUMN Notes nvarchar(500) NULL; IF COL_LENGTH('dbo.TblCashMove','IsPayrollDeduction') IS NULL ALTER TABLE dbo.TblCashMove ADD IsPayrollDeduction bit NULL; IF COL_LENGTH('dbo.TblCashMove','IsEmployeePayrollIncome') IS NULL ALTER TABLE dbo.TblCashMove ADD IsEmployeePayrollIncome bit NULL");
 await batch("IF OBJECT_ID(N'dbo.TblEmpBranchWorkDayClose',N'U') IS NULL CREATE TABLE dbo.TblEmpBranchWorkDayClose(BranchID int,WorkDate date,State nvarchar(20),PRIMARY KEY(BranchID,WorkDate))");
 await batch("INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(201,'"+tenant+"',N'ايرادات',N'تمويل من موظف'),(202,'"+tenant+"',N'ايرادات',N'تبس'),(208,'"+tenant+"',N'ايرادات',N'QA ordinary receipt')");
 await batch("INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES(7,2,0,1,1,'2020-01-01')");
 await batch("INSERT dbo.TblEmp(EmpID,EmpName,TenantId,isActive,Job) VALUES(15,N'QA shared settlement employee','"+tenant+"',1,N'barber')");
 await batch("INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES(15,1,1,1,1,'2020-01-01'),(15,2,0,1,1,'2020-01-01')");
 await batch("INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(150,'"+tenant+"',N'مصروفات',N'QA settlement employee'),(203,'"+tenant+"',N'مصروفات',N'تحويل تسوية مستحقات موظف'),(204,'"+tenant+"',N'ايرادات',N'تحويل تسوية مستحقات موظف'),(205,'"+tenant+"',N'ايرادات',N'رد سلفة'),(206,'"+tenant+"',N'ايرادات',N'تحويل بين طرق الدفع'),(207,'"+tenant+"',N'مصروفات',N'تحويل بين طرق الدفع');INSERT dbo.TblExpCatEmpMap(ExpINID,EmpID,TxnKind,IsActive) VALUES(150,15,N'advance',1)");
 await batch("CREATE TABLE dbo.TblEmpBranchSettlement(SettlementID bigint IDENTITY PRIMARY KEY,EmpID int,SourceBranchID int,DestBranchID int,Amount decimal(12,2),SettlementType nvarchar(40),SettlementDate date,Notes nvarchar(500),SourceBusinessDayID int,DestBusinessDayID int,IdempotencyKey nvarchar(80) UNIQUE,CreatedByUserID int,SourceCashMoveID int NULL,DestCashMoveID int NULL,SourceLedgerEntryID int NULL,DestLedgerEntryID int NULL,IsVoided bit DEFAULT 0,VoidReason nvarchar(500) NULL,VoidedAt datetime2 NULL,VoidedByUserID int NULL,ReversalOfSettlementID bigint NULL)");
 await batch("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,Notes,IsVoided,CreatedByUserID) VALUES(1,15,'"+today+"',N'credit',N'monthly_salary',3000,'"+sourceMonth+"',N'FixtureOpeningSalary',103,N'synthetic settlement source entitlement',0,7)");
 if(seedHistoricalOpening)await batch("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,Notes,IsVoided,CreatedByUserID) VALUES(1,7,'"+today+"',N'credit',N'monthly_salary',1000,'"+sourceMonth+"',N'FixtureOpeningSalary',101,N'synthetic opening entitlement',0,7),(2,8,'"+today+"',N'credit',N'monthly_salary',500,'"+sourceMonth+"',N'FixtureOpeningSalary',102,N'synthetic opening entitlement',0,8)");
 // Schema and preexisting entitlements are test fixture inputs, not a payroll writer proof.
 console.log('MONTH_FIXTURE_OPENING_INPUTS 1000,500; not evidence of real salary booking');
}

async function setupDay(dayIndex){
 const stamp=new Date(first.getTime()+dayIndex*86400000).toISOString().slice(0,10);
 setClock(stamp);
 if(dayIndex===0)return;
 for(const [b,u] of [[1,7],[2,8]]){
  const who=cookie(u,b);
  const d=await call('/api/day/open',who,'POST');status(d,201,'next business day open '+stamp);assert.equal(d.json.day.BranchID,b);assert.equal(d.json.day.NewDay,stamp);
  const sh=await call('/api/shift/open',who,'POST',{shiftID:1});status(sh,201,'new shift open '+stamp);assert.equal(sh.json.shift.BusinessDayID,d.json.day.ID);
 }
}

async function closeDay(who,b,dayCash,shiftCash,dayCard=0,shiftCard=0){
 const identity=await query("SELECT d.ID dayId,s.ID shiftId FROM dbo.TblNewDay d JOIN dbo.TblShiftMove s ON s.BusinessDayID=d.ID AND s.BranchID=d.BranchID AND s.Status=1 WHERE d.BranchID="+b+" AND d.NewDay='"+today+"' AND d.Status=1");
 assert.equal(identity.length,1,'one active synthetic day/shift to close');const {dayId,shiftId}=identity[0];
 // Amounts are independent cents accumulator values, not the app report's systemAmount.
 // The SELECTs below verify actual written method totals against that oracle.
 const compare=async(scope,expected)=>{const r=await query("SELECT PaymentMethodID,COALESCE(SUM(CASE WHEN inOut=N'in' THEN GrandTolal WHEN inOut=N'out' THEN -GrandTolal ELSE 0 END),0) net FROM dbo.TblCashMove WHERE BranchID="+b+" AND "+scope+" GROUP BY PaymentMethodID ORDER BY PaymentMethodID");for(const [method,amount] of Object.entries(expected)){assert.equal(minor(r.find(x=>x.PaymentMethodID===Number(method))?.net??0),amount,'authoritative fixture method net '+b+' '+scope+' '+method);}assert.ok(r.every(x=>Object.hasOwn(expected,x.PaymentMethodID)||minor(x.net)===0));};
 const dayExpected={1:dayCash,2:dayCard},shiftExpected={1:shiftCash,2:shiftCard};
 await compare('BusinessDayID='+dayId,dayExpected);await compare('ShiftMoveID='+shiftId,shiftExpected);
 const payload=expected=>Object.entries(expected).map(([paymentMethodId,cents])=>({paymentMethodId:Number(paymentMethodId),systemAmount:cents/100,countedAmount:cents/100}));
 const verify=async(expected,shiftOnly)=>{const rows=await query("SELECT PaymentMethodID,SystemAmount,CountedAmount,VarianceAmount FROM dbo.TblTreasuryCloseRecon WHERE BranchID="+b+" AND NewDay="+dayId+" AND ShiftMoveID "+(shiftOnly?"="+shiftId:"IS NULL")+" ORDER BY PaymentMethodID");
  assert.deepEqual(rows.map(x=>[x.PaymentMethodID,minor(x.SystemAmount),minor(x.CountedAmount),minor(x.VarianceAmount)]),Object.entries(expected).map(([method,value])=>[Number(method),value,value,0]));};
 const sj=await call('/api/treasury/shift-reconciliation?expectedBranchId='+b,who,'POST',{shiftMoveId:shiftId,reconciliations:payload(shiftExpected),reason:'QA exact independent cents'});status(sj,200,'signed shift reconciliation '+b+' '+today);await verify(shiftExpected,true);
 const dj=await call('/api/treasury/reconciliation?expectedBranchId='+b,who,'POST',{newDay:today,reconciliations:payload(dayExpected),reason:'QA exact independent cents'});status(dj,200,'signed day reconciliation '+b+' '+today);await verify(dayExpected,false);
 const left=await query("SELECT COUNT(*) n FROM dbo.TblNewDay WHERE ID="+dayId+" AND Status=1"),shifts=await query("SELECT COUNT(*) n FROM dbo.TblShiftMove WHERE ID="+shiftId+" AND Status=1");
 assert.deepEqual([left[0].n,shifts[0].n],[0,0]);console.log('MONTH_RECONCILIATION_PASS',b,today,JSON.stringify({dayExpected,shiftExpected}));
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
 const payload={expINID:emp===7?110:emp===8?120:150,paymentMethodId:1,amount,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:emp,expectedBranchId:b,purpose:'ordinary'}};
 const r=await call('/api/expenses',who,'POST',payload);status(r,201,'ordinary withdrawal');assert.equal(r.json.ledgerDualWrite,true);
 const again=await call('/api/expenses',who,'POST',payload);status(again,200,'ordinary withdrawal replay');assert.equal(again.json.cashMoveId,r.json.cashMoveId);
 const v=await query("SELECT COUNT(*) n FROM dbo.TblEmpLedgerEntry WHERE EmpID="+emp+" AND BranchID="+b+" AND CashMoveID="+r.json.cashMoveId+" AND EntryDirection=N'debit' AND Amount="+amount+" AND IsVoided=0");
 assert.equal(v[0].n,1);
}

async function funding(who,b,emp,amount){
 const key=randomUUID(),p={empId:emp,amount,paymentMethodId:1,date:today,notes:'full month employee funding',idempotencyKey:key};
 const r=await call('/api/admin/hr/employee-ledger/employee-funding',who,'POST',p,{'idempotency-key':key});status(r,201,'employee funding');
 const again=await call('/api/admin/hr/employee-ledger/employee-funding',who,'POST',p,{'idempotency-key':key});status(again,200,'funding stable-key replay');assert.equal(again.json.cashMoveId,r.json.cashMoveId);
 const e=await query("SELECT COUNT(*) n FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblCashMove c ON c.ID=l.CashMoveID WHERE l.EmpID="+emp+" AND l.BranchID="+b+" AND l.EntryReason=N'employee_funding' AND l.EntryDirection=N'credit' AND l.Amount="+amount+" AND c.BranchID="+b+" AND c.GrandTolal="+amount+" AND c.inOut=N'in' AND l.EntryDate='"+today+"'");
 assert.equal(e[0].n,1);
}
async function tip(who,b,emp,invoiceTotal,amount){
 const key=randomUUID(),p={empId:emp,invoiceTotal,amountPaid:invoiceTotal+amount,paymentMethodId:1,idempotencyKey:key};
 const r=await call('/api/pos/tips',who,'POST',p,{'idempotency-key':key});status(r,201,'employee tip');
 const again=await call('/api/pos/tips',who,'POST',p,{'idempotency-key':key});status(again,200,'tip stable-key replay');assert.equal(again.json.cashMoveId,r.json.cashMoveId);
 const e=await query("SELECT COUNT(*) n FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblCashMove c ON c.ID=l.CashMoveID WHERE l.EmpID="+emp+" AND l.BranchID="+b+" AND l.EntryReason=N'tip' AND l.EntryDirection=N'credit' AND l.Amount="+amount+" AND c.BranchID="+b+" AND c.GrandTolal="+amount+" AND c.inOut=N'in' AND l.EntryDate='"+today+"'");
 assert.equal(e[0].n,1);
}
async function settle(){
 await ordinaryWithdrawal(cookie(8,2),2,15,800);
 await ledger(cookie(7,1),1,15,sourceMonth,300000);await ledger(cookie(8,2),2,15,sourceMonth,-80000);
 const p={empId:15,sourceBranchId:1,destBranchId:2,amount:800,date:today,month:sourceMonth,settlementType:'cash_transfer',paymentMethodId:1,cashConfirmed:true,idempotencyKey:randomUUID(),notes:'QA'};
 const route='/api/admin/hr/employee-ledger/inter-branch-settlement';
 const r=await call(route,cookie(7,1),'POST',p);status(r,201,'actual interbranch settlement');
 const retry=await call(route,cookie(7,1),'POST',p);status(retry,200,'settlement replay');assert.equal(retry.json.settlementId,r.json.settlementId);
 await ledger(cookie(7,1),1,15,sourceMonth,220000);await ledger(cookie(8,2),2,15,sourceMonth,0);
 const q=await query("SELECT c.BranchID,c.inOut,c.GrandTolal,l.EntryDirection,l.Amount,l.EmpID FROM dbo.TblEmpBranchSettlement s CROSS APPLY(VALUES(s.SourceCashMoveID,s.SourceLedgerEntryID),(s.DestCashMoveID,s.DestLedgerEntryID)) p(cash,ledger) JOIN dbo.TblCashMove c ON c.ID=p.cash JOIN dbo.TblEmpLedgerEntry l ON l.ID=p.ledger WHERE s.SettlementID="+r.json.settlementId+" ORDER BY c.BranchID");
 assert.deepEqual(q.map(x=>[x.BranchID,x.inOut,minor(x.GrandTolal),x.EntryDirection,minor(x.Amount),x.EmpID]),[[1,'out',80000,'debit',80000,15],[2,'in',80000,'credit',80000,15]]);
 console.log('MONTH_INTERBRANCH_SETTLEMENT_PASS 3000,-800 -> 2200,0; exact four legs');
}

async function repayCycle(){
 const who=cookie(8,2),route='/api/admin/hr/employee-ledger/advance-repayment',cash0=await sqlCash(2,today,today);
 await ordinaryWithdrawal(who,2,15,100);
 await ledger(who,2,15,sourceMonth,-10000);
 const preview=await call(route+'?empId=15&branchId=2',who);status(preview,200,'repayment outstanding preview');assert.equal(preview.json.outstandingDebt,100);
 const p={empId:15,amount:40,paymentMethodId:1,date:today,idempotencyKey:randomUUID(),notes:'QA',branchId:2};
 const r=await call(route,who,'POST',p);status(r,201,'partial repayment');const again=await call(route,who,'POST',p);status(again,200,'partial repayment replay');assert.equal(again.json.cashMoveId,r.json.cashMoveId);
 await ledger(who,2,15,sourceMonth,-6000);
 status(await call(route+'/void',who,'POST',{ledgerEntryId:r.json.ledgerEntryId,date:today,reason:'QA repayment return'}),200,'repayment void');
 await ledger(who,2,15,sourceMonth,-10000);
 const settled=await call(route,who,'POST',{...p,amount:100,idempotencyKey:randomUUID()});status(settled,201,'full repayment');
 await ledger(who,2,15,sourceMonth,0);assert.equal(await sqlCash(2,today,today),cash0);
 console.log('MONTH_ADVANCE_REPAYMENT_PASS: 100 debt, repay40, reverse40, repay100, net cash0 and balance0');
}
async function paymentTransfer(){
 const who=cookie(7,1),route='/api/treasury/transfer',cashBefore=await sqlCash(1,today,today);
 const methodNet=async(id)=>minor((await query("SELECT COALESCE(SUM(CASE WHEN inOut=N'in' THEN GrandTolal ELSE -GrandTolal END),0) net FROM dbo.TblCashMove WHERE BranchID=1 AND PaymentMethodID="+id+" AND invDate='"+today+"'"))[0].net);
 const cash=await methodNet(1),card=await methodNet(2),p={amount:50,fromPaymentMethodId:1,toPaymentMethodId:2,notes:'QA',idempotencyKey:randomUUID()};
 const r=await call(route,who,'POST',p);status(r,200,'internal payment transfer');const retry=await call(route,who,'POST',p);status(retry,200,'transfer replay');assert.equal(retry.json.expenseId,r.json.expenseId);assert.equal(retry.json.incomeId,r.json.incomeId);
 assert.equal(await methodNet(1),cash-5000);assert.equal(await methodNet(2),card+5000);assert.equal(await sqlCash(1,today,today),cashBefore);
 const daily=await call('/api/treasury/daily-summary?dateFrom='+today+'&dateTo='+today+'&expectedBranchId=1&includeMovementTotals=1',who);status(daily,200,'transfer daily report');assert.equal(minor(daily.json.movementTotals.internalTransferAmount),5000);
 console.log('MONTH_INTERNAL_TRANSFER_PASS: Cash−50 Card+50 total0, same replay, hidden from gross movement');
}
async function productPayout(who,b,emp,amount){
 const a=await query("SELECT TOP 1 PostingID FROM dbo.ProductTargetLedgerPosting WHERE BranchID="+b+" AND SellerEmpID="+emp+" AND Kind=N'credit' ORDER BY PostingID");
 const postingId=Number(a[0].PostingID);
 const p={expINID:b===1?110:120,paymentMethodId:1,amount,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:emp,expectedBranchId:b,purpose:'product',creditPostingId:postingId}};
 const r=await call('/api/expenses',who,'POST',p);status(r,201,'product target payout');assert.equal(r.json.productTargetAllocatedMinor,minor(amount));
 const retry=await call('/api/expenses',who,'POST',p);status(retry,200,'product payout replay');assert.equal(retry.json.cashMoveId,r.json.cashMoveId);
}
async function deduct(who,b,emp,amount) {
 const before=await sqlCash(b,today,today);const p={employeeId:emp,entryDate:today,amount,notes:'synthetic noncash payroll correction'};
 const key=randomUUID();const first=await call('/api/deductions',who,'POST',p,{'idempotency-key':key});status(first,201,'noncash deduction');
 const retry=await call('/api/deductions',who,'POST',p,{'idempotency-key':key});status(retry,200,'noncash deduction replay');assert.equal(await sqlCash(b,today,today),before);
}

async function reissueSameMoney(who,b,id,body){
 const route='/api/sales/'+id, before=await query("SELECT ID,GrandTolal,PaymentMethodID FROM dbo.TblCashMove WHERE BranchID="+b+" AND invID="+id+" AND invType=N'مبيعات' ORDER BY ID");
 const preview=await call(route+'/versioned-reissue',who);status(preview,200,'same ID reissue preview');
 const p={...body,reason:'synthetic exact same money reissue',correctionMode:'same_money_reissue',versionRequestId:randomUUID(),expectedRevisionToken:preview.json.revisionToken};
 const r=await call(route,who,'PUT',p);status(r,200,'same money reissue');assert.equal(r.json.invID,id);assert.equal(r.json.versionedReissue,true);
 const retry=await call(route,who,'PUT',p);status(retry,200,'same money reissue replay');assert.equal(retry.json.replayed,true);
 const after=await query("SELECT ID,GrandTolal,PaymentMethodID FROM dbo.TblCashMove WHERE BranchID="+b+" AND invID="+id+" AND invType=N'مبيعات' ORDER BY ID");
 assert.deepEqual(after,before);assert.equal(after.length,1);console.log('MONTH_SAME_ID_REISSUE_PASS',b,id);
}
async function rolloverProduct(who,b,emp,amount){
 const t=totals[b],id=Number((await query("SELECT TOP 1 PostingID FROM dbo.ProductTargetLedgerPosting WHERE BranchID="+b+" AND SellerEmpID="+emp+" AND Kind=N'credit' ORDER BY PostingID"))[0].PostingID);
 const endpoint='/api/admin/hr/employee-ledger/month-carryover';
 const q=await call(endpoint+'?empId='+emp+'&branchId='+b+'&sourceMonth='+sourceMonth+'&destinationMonth='+destinationMonth+'&purpose=product&creditPostingId='+id+'&amount='+amount,who);status(q,200,'product claim rollover preview');
 assert.equal(q.json.selectedRemainingMinor,6000);assert.equal(minor(q.json.sourceBalance),t.earned-t.productPaid);assert.equal(minor(q.json.destinationBalance),t.ordinary);
 const p={purpose:'product',empId:emp,branchId:b,creditPostingId:id,sourceMonth,destinationMonth,amount,expectedRemainingMinor:6000,expectedSourceBalance:q.json.sourceBalance,expectedDestinationBalance:q.json.destinationBalance,requestKey:randomUUID(),reason:'QA noncash claim rollover'};
 const before=await query('SELECT COUNT(*) n FROM dbo.TblCashMove');const r=await call(endpoint,who,'POST',p);status(r,201,'typed product rollover');status(await call(endpoint,who,'POST',p),200,'typed product rollover retry');assert.deepEqual(await query('SELECT COUNT(*) n FROM dbo.TblCashMove'),before);
 t.productCarried=minor(amount);await ledger(who,b,emp,sourceMonth,t.earned-t.productPaid-t.productCarried);await ledger(who,b,emp,destinationMonth,t.ordinary+t.productCarried);
 console.log('MONTH_PRODUCT_CARRYOVER_PASS',b,amount);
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
  await seed();await require('./seed-normal-target-queue-schema.cjs')({batch,migrate});await monthSeed();await batch("INSERT dbo.TblPaymentMethods VALUES(2,'"+tenant+"',N'QA Visa')");
  await batch("CREATE TABLE dbo.TblTreasuryCloseRecon(ID int IDENTITY PRIMARY KEY,NewDay int,ShiftMoveID int NULL,PaymentMethodID int NULL,SystemAmount decimal(18,2),CountedAmount decimal(18,2),Notes nvarchar(400),ClosedByUserID int,BranchID int,IsActive bit default 1,ClosedAt datetime2 default SYSUTCDATETIME(),VarianceAmount AS CountedAmount-SystemAmount)");
  await boot('legacy');
  for(let i=0;i<numberDays;i++){
   await setupDay(i);
   if(i===Math.floor(numberDays/2)){await stop();await boot('extracted');}
   const dailyByBranch={},shiftByBranch={},dayCardByBranch={1:0,2:0},shiftCardByBranch={1:0,2:0};
   for(const [b,u,emp] of [[1,7,7],[2,8,8]]){
    const who=cookie(u,b),t=totals[b],price=200+(i%7)*3+b;let daily=minor(price),shiftNet=daily;
    const body=serviceBody(emp,price);const id=await sale(who,body,'service '+b+' '+today);
    t.cash+=daily;t.services+=daily;if(i===17)await reissueSameMoney(who,b,id,body);
    if(i%5===0){const p=productBody(emp);const pi=await sale(who,p,'product '+b+' '+today);
      const replay=await call('/api/sales',who,'POST',p);status(replay,200,'product retry');assert.equal(replay.json.invID,pi);
      daily+=45000;shiftNet+=45000;t.cash+=45000;t.products+=45000;t.productCount++;t.earned+=9000;t.cogs+=25000;
      const e=await query("SELECT NetMinor,EarnedMinor,ProvenCogsMinor FROM dbo.ProductTargetEarning WHERE InvID="+pi+" AND BranchID="+b);
      assert.deepEqual(e.map(x=>[Number(x.NetMinor),Number(x.EarnedMinor),Number(x.ProvenCogsMinor)]),[[45000,9000,25000]]);
    }
    if(i===3){
      const p={amount:25.25,paymentMethodId:1,expInId:208,expectedBranchId:b,idempotencyKey:randomUUID(),notes:'QA authorized normal incoming receipt'};
      // The administrator also has an authorized view on branch 2; their open operational shift remains in branch 1.
      const receiptWho=b===1?cookie(7,2):who;
      const receipt=await call('/api/incomes',receiptWho,'POST',p);status(receipt,201,'authorized income follows open shift');
      const receiptId=Number(receipt.json.ID);assert.ok(Number.isSafeInteger(receiptId)&&receiptId>0);
      const posted=await query('SELECT c.BranchID,c.BusinessDayID,c.ShiftMoveID,c.GrandTolal,s.BranchID AS ShiftBranch,s.BusinessDayID AS ShiftDay FROM dbo.TblCashMove c JOIN dbo.TblShiftMove s ON s.ID=c.ShiftMoveID WHERE c.ID='+receiptId);
      assert.equal(posted.length,1);assert.equal(posted[0].BranchID,b);assert.equal(posted[0].ShiftBranch,b);assert.equal(posted[0].BusinessDayID,posted[0].ShiftDay);assert.equal(minor(posted[0].GrandTolal),2525);
      daily+=2525;shiftNet+=2525;t.cash+=2525;
      console.log('SIGNED_INCOME_AUTHORIZED_PASS',b);
    }
    if(i===4){await funding(who,b,emp,75);daily+=7500;t.cash+=7500;t.ordinary+=7500;}
    if(i===6){await tip(who,b,emp,price,15);daily+=1500;shiftNet+=1500;t.cash+=1500;t.ordinary+=1500;}
    if(i===11){await productPayout(who,b,emp,30);daily-=3000;shiftNet-=3000;t.cash-=3000;t.productPaid+=3000;}
    if(i===9){await ordinaryWithdrawal(who,b,emp,40);daily-=4000;shiftNet-=4000;t.cash-=4000;t.ordinary-=4000;}
    if(i===14){await deduct(who,b,emp,15);t.ordinary-=1500;}
    if(i===20){
      const p=productBody(emp);const id=await sale(who,p,'refundable product');
      status(await call('/api/sales/'+id,who,'DELETE',{reason:'Full month QA confirmed refund',refundConfirmed:true,refundAllocations:[{paymentMethodId:1,amount:450}]}),200,'same day full product refund');
      const r=await query("SELECT p.Kind,l.Amount,l.EntryDirection FROM dbo.ProductTargetLedgerPosting p JOIN dbo.TblEmpLedgerEntry l ON l.ID=p.LedgerEntryID WHERE p.InvID="+id+" AND p.BranchID="+b+" ORDER BY p.PostingID");
      assert.deepEqual(r.map(x=>[x.Kind,minor(x.Amount),x.EntryDirection]),[['credit',9000,'credit'],['reversal',9000,'debit']]);
    }
    dailyByBranch[b]=daily;shiftByBranch[b]=shiftNet;
   }
   if(i===12){await settle();dailyByBranch[1]-=80000;totals[1].cash-=80000;shiftByBranch[2]-=80000;}
   if(i===18){await repayCycle();shiftByBranch[2]-=10000;}
   if(i===19){await paymentTransfer();dayCardByBranch[1]=5000;shiftCardByBranch[1]=5000;}
   for(const [b,u] of [[1,7],[2,8]]){const who=cookie(u,b),daily=dailyByBranch[b];await treasury(who,b,today,today,daily);await closeDay(who,b,daily-dayCardByBranch[b],shiftByBranch[b]-shiftCardByBranch[b],dayCardByBranch[b],shiftCardByBranch[b]);rows.push({date:today,branch:b,expectedCashMinor:daily});}
   console.log('MONTH_DAY_PASS',today,JSON.stringify(rows.slice(-2)));
  }
  const start=sourceMonth+'-01',finish=end.toISOString().slice(0,10);
  for(const [b,u,emp] of [[1,7,7],[2,8,8]]){
   const t=totals[b],who=cookie(u,b);
   await treasury(who,b,start,finish,t.cash);
   const i=await query("SELECT COALESCE(SUM(CASE WHEN z.isProduct=1 THEN z.amount ELSE 0 END),0) product,COALESCE(SUM(CASE WHEN z.isProduct=0 THEN z.amount ELSE 0 END),0) service FROM (SELECT h.GrandTotal amount,d.isProduct FROM dbo.TblinvServHead h CROSS APPLY (SELECT MAX(CASE WHEN ProType=N'pro' THEN 1 ELSE 0 END) isProduct FROM dbo.TblinvServDetail WHERE invID=h.invID AND invType=h.invType) d WHERE h.BranchID="+b+" AND h.invDate BETWEEN '"+start+"' AND '"+finish+"') z");
   assert.deepEqual([minor(i[0].service),minor(i[0].product)],[t.services,t.products]);
   await ledger(who,b,emp,sourceMonth,t.ordinary+t.earned-t.productPaid);
   assert.equal(Number((await query('SELECT QtyOnHand FROM dbo.TblBranchInventory WHERE BranchID='+b+' AND ProID=100'))[0].QtyOnHand),100-t.productCount);await productDashboard(who,b);
   await rolloverOrdinary(who,b,emp,t.ordinary/100);await rolloverProduct(who,b,emp,60);
  }
  setClock(destinationMonth+'-01');
  for(const [b,u,emp] of [[1,7,7],[2,8,8]]){
   const r=await call('/api/treasury/daily-summary?dateFrom='+destinationMonth+'-01&dateTo='+destinationMonth+'-01&expectedBranchId='+b+'&includeEmployeeFundingOpening=1',cookie(u,b));status(r,200,'next month treasury');
   assert.equal(minor(r.json.summary.grandNet),0);
   assert.equal(r.json.monthlyEmployeeFundingOpening?.status,'verified');assert.equal(minor(r.json.monthlyEmployeeFundingOpening.openingEmployeeFunding),totals[b].ordinary);assert.equal(r.json.monthlyEmployeeFundingOpening.productOpeningStatus,'verified');assert.equal(minor(r.json.monthlyEmployeeFundingOpening.openingProductTargetFunding),totals[b].productCarried);
   await ledger(cookie(u,b),b,emp,destinationMonth,totals[b].ordinary+totals[b].productCarried);
   console.log('MONTH_NEXT_PERIOD_PASS',b,JSON.stringify(r.json.monthlyEmployeeFundingOpening??null));
  }
  // Initial day/shift is fixture setup; each remaining day and shift is opened/closed via signed HTTP.
  console.log('MONTH_FULL_ACCOUNTING_PASS',JSON.stringify({sourceMonth,days:numberDays,branches:2,dayBranchAssertions:rows.length,totals,scope:'actual signed HTTP and SQL, signed daily/shift open-close, both sale writers; fixture-controlled clock and opening salary inputs'}));
 }finally{await stop();if(pool)await pool.close();fs.rmSync(clockDir,{recursive:true,force:true});}
}

async function mainRetry(){
 setClock(new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()));
 try{
  pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();
  await seed();await require('./seed-normal-target-queue-schema.cjs')({batch,migrate});await monthSeed();await boot('legacy');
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
   console.log('RETRY_PROBE_FIRST',kind,JSON.stringify({status:first.status,reason:first.json?.error,evidence:firstEvidence}));
   if(first.status!==201||firstEvidence.n!==1||firstEvidence.amountMinor!==minor(amount)||firstEvidence.distinctCash!==1){defects.push(kind+' first post could not be proved');continue;}
   const second=await call(endpoint,who,'POST',payload,{'idempotency-key':key}),after=await count();
   const passed=after.n===1&&after.amountMinor===minor(amount)&&after.distinctCash===1;
   console.log('RETRY_PROBE_RESULT',kind,JSON.stringify({first: first.status, second:second.status, expectedMinor:minor(amount),actual:after,passed}));
   if(!passed)defects.push(kind+' duplicate or inconsistent retry');
  }
  assert.deepEqual(defects,[],'same-request cash + ledger exactly once');
 }finally{await stop();if(pool)await pool.close();fs.rmSync(clockDir,{recursive:true,force:true});}
}

async function mainRecon(){
 setClock(new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()));
 try{
  pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();
  await seed();await require('./seed-normal-target-queue-schema.cjs')({batch,migrate});await monthSeed();
  await batch("CREATE TABLE dbo.TblTreasuryCloseRecon(ID int IDENTITY PRIMARY KEY,NewDay int,ShiftMoveID int NULL,PaymentMethodID int NULL,SystemAmount decimal(18,2),CountedAmount decimal(18,2),Notes nvarchar(400),ClosedByUserID int,BranchID int,IsActive bit default 1,ClosedAt datetime2 default SYSUTCDATETIME(),VarianceAmount AS CountedAmount-SystemAmount)");
  await batch("INSERT dbo.TblPaymentMethods VALUES(2,'"+tenant+"',N'QA Card'),(3,'"+tenant+"',N'QA Other zero')");
  await boot('legacy');
  const defects=[];
  for(const [b,u,emp] of [[1,7,7],[2,8,8],[4,12,10]]){
   await sale(cookie(u,b),serviceBody(emp,100),'recon known cash');
   if(b===4){const p=serviceBody(emp,50);p.payCash=0;p.payVisa=50;p.paymentAllocations=[{paymentMethodId:2,amount:50}];p.paymentMethodId=2;await sale(cookie(u,b),p,'recon known card');}
  }
  const read=async(b,shift)=>await query("SELECT NewDay,ShiftMoveID,PaymentMethodID,SystemAmount,CountedAmount,VarianceAmount FROM dbo.TblTreasuryCloseRecon WHERE BranchID="+b+" AND ShiftMoveID "+(shift===null?"IS NULL":"="+shift)+" ORDER BY ID");
  const day=(u,b,items)=>call('/api/treasury/reconciliation?expectedBranchId='+b,cookie(u,b),'POST',{newDay:today,reconciliations:items,reason:'QA signed fixture reconciliation'});
  const shift=(u,b,sm,items)=>call('/api/treasury/shift-reconciliation?expectedBranchId='+b,cookie(u,b),'POST',{shiftMoveId:sm,reconciliations:items,reason:'QA signed fixture reconciliation'});
  const item=(paymentMethodId,systemAmount,countedAmount)=>({paymentMethodId,systemAmount,countedAmount});
  let first=await day(7,1,[item(1,999,999)]),e=await read(1,null);
  console.log('RECON_PROBE day_spoof',JSON.stringify({actualCashMinor:await sqlCash(1,today,today),status:first.status,rows:e,error:first.json.error}));
  if(first.status===200&&e.some(x=>minor(x.SystemAmount)===99900))defects.push('day trusted spoofed systemAmount 999 although cash=100');
  first=await shift(8,2,23,[item(1,999,999)]);e=await read(2,23);
  console.log('RECON_PROBE shift_spoof',JSON.stringify({actualCashMinor:await sqlCash(2,today,today),status:first.status,rows:e,error:first.json.error}));
  if(first.status===200&&e.some(x=>minor(x.SystemAmount)===99900))defects.push('shift trusted spoofed systemAmount 999 although cash=100');
  const dup=await day(8,2,[item(1,100,100),item(1,100,100)]);e=await read(2,null);
  console.log('RECON_PROBE day_duplicate_method',JSON.stringify({status:dup.status,rows:e,error:dup.json.error}));
  if(dup.status===200&&e.filter(x=>x.PaymentMethodID===1).length>1)defects.push('day accepted duplicate payment method');
  const zero=await shift(12,4,43,[item(1,100,100),item(2,50,50),item(3,0,500)]);e=await read(4,43);
  const variance=zero.json?.variances?.find(x=>x.paymentMethodId===3);
  console.log('RECON_PROBE zero_system_positive_variance',JSON.stringify({status:zero.status,variance,rows:e,error:zero.json.error}));
  if(zero.status===200&&variance&&variance.status!=='critical')defects.push('zero balance plus 500 counted classified non-critical');
  const omit=await day(12,4,[item(1,100,100)]);e=await read(4,null);
  console.log('RECON_PROBE day_omits_nonzero_card',JSON.stringify({actualDrawerMinor:await sqlCash(4,today,today),status:omit.status,rows:e,error:omit.json.error}));
  if(omit.status===200&&!e.some(x=>x.PaymentMethodID===2))defects.push('day closed despite omitted Card 50');
  for(const [label,response] of [['day_spoof',first],['duplicate',dup],['zero',zero],['omit',omit]])if(response.status>=500)console.log('RECON_FIXTURE_OR_SERVER_ERROR',label,response.status,response.json.error);
  console.log('RECON_DEFECTS',JSON.stringify(defects));assert.deepEqual(defects,[],'reconciliation authoritative amount and complete unique methods');
 }finally{await stop();if(pool)await pool.close();fs.rmSync(clockDir,{recursive:true,force:true});}
}

async function mainUnified(){
  try {
    pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();
    await seed();await require('./seed-normal-target-queue-schema.cjs')({batch,migrate});await monthSeed(false);
    await boot('legacy');
    const readiness=(u,b,month=sourceMonth,expected=b)=>call('/api/admin/hr/employee-ledger/source-readiness?month='+month+'&expectedBranchId='+expected,cookie(u,b));
    const pre=await readiness(7,1);status(pre,200,'signed pre-070 aggregate screening');const vis=(await query("SELECT CASE WHEN USER_NAME()=N'dbo' OR IS_SRVROLEMEMBER(N'sysadmin')=1 THEN 1 ELSE 0 END AS v"))[0].v;assert.equal(pre.json.schemaState,Number(vis)===1?'absent':'unknown');assert.ok(!['PositiveBalanceMinor','DebtBalanceMinor','CreditMinor','DebitMinor'].some(k=>Object.hasOwn(pre.json.screening,k)));assert.equal(pre.json.screening.OtherDebitRows,0);assert.equal(pre.json.exactEvidence,null);assert.equal(pre.json.screening.AccountCount,1);assert.equal(pre.json.screening.PositiveAccounts,1);assert.equal(pre.json.automaticAttributionReady,false);
    status(await readiness(7,1,sourceMonth,2),409,'no raw peer branch override');
    status(await readiness(9,1),403,'report-only partner cannot read manager readiness');
    await migrate('docs/finance/unified-employee-expense-evidence-draft.sql');
    // Fixture-only registered-schema marker permits actual source proof reads.
    // It is NOT an approval or real 070 migration proof.
    await migrate('db/drvo-migrations/000-registry/schema.sql');
    await batch("INSERT dbo.DrvoSchemaMigration(MigrationId,MigrationKey,Name,Checksum) VALUES(70,N'unified-employee-expense-evidence',N'Synthetic fixture marker only',N'875ba25942c5f954566db3dd0146205a2502f1297a2706bd2b53356173c8ef64')");
    await batch("IF COL_LENGTH('dbo.TblEmp','EmploymentType') IS NULL ALTER TABLE dbo.TblEmp ADD EmploymentType nvarchar(20); IF COL_LENGTH('dbo.TblEmp','IsPayrollEnabled') IS NULL ALTER TABLE dbo.TblEmp ADD IsPayrollEnabled bit;");
    await batch("CREATE TABLE dbo.TblEmpBranchPayrollPlan(PlanID int IDENTITY PRIMARY KEY,EmpID int,BranchID int,PayType nvarchar(20),MonthlySalary decimal(12,2),HourlyRate decimal(12,4),DailyRate decimal(12,2),EffectiveFrom date,EffectiveTo date,IsActive bit);");
    await batch("INSERT dbo.TblEmpBranchPayrollPlan(EmpID,BranchID,PayType,MonthlySalary,EffectiveFrom,IsActive) VALUES(7,1,N'monthly',50,'"+sourceMonth+"-01',1),(8,2,N'monthly',50,'"+sourceMonth+"-01',1)");
    await batch("INSERT dbo.TblPaymentMethods VALUES(2,'"+tenant+"',N'QA Card')");
    await batch("CREATE TABLE dbo.TblTreasuryCloseRecon(ID int IDENTITY PRIMARY KEY,NewDay int,ShiftMoveID int NULL,PaymentMethodID int NULL,SystemAmount decimal(18,2),CountedAmount decimal(18,2),Notes nvarchar(400),ClosedByUserID int,BranchID int,IsActive bit default 1,ClosedAt datetime2 default SYSUTCDATETIME(),VarianceAmount AS CountedAmount-SystemAmount)");
    const allocation=async(b,emp,cashId)=>{
      const a=await query("SELECT s.SourceKind,l.AmountMinor FROM dbo.EmployeeExpenseAllocationEvent e JOIN dbo.EmployeeExpenseAllocationLine l ON l.EventID=e.EventID LEFT JOIN dbo.EmployeeExpenseAllocationSource s ON s.SourceSliceID=l.SourceSliceID WHERE e.Kind=N'expense' AND e.BranchID="+b+" AND e.EmpID="+emp+" AND e.CashMoveID="+cashId+" ORDER BY l.Ordinal");
      return a.map(x=>[x.SourceKind,Number(x.AmountMinor)]);
    };
    const draw=async(who,b,emp,amount,expected)=>{
      const p={expINID:emp===15?150:b===1?110:120,paymentMethodId:1,amount,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:emp,expectedBranchId:b}};
      const r=await call('/api/expenses',who,'POST',p);status(r,201,'one unified employee expense');
      const retry=await call('/api/expenses',who,'POST',p);status(retry,200,'one unified expense replay');assert.equal(retry.json.cashMoveId,r.json.cashMoveId);
      assert.deepEqual(await allocation(b,emp,r.json.cashMoveId),expected);
      const one=await query("SELECT COUNT(*) n FROM dbo.TblEmpLedgerEntry WHERE CashMoveID="+r.json.cashMoveId+" AND EmpID="+emp+" AND BranchID="+b+" AND Amount="+amount+" AND EntryDirection=N'debit' AND IsVoided=0");
      assert.equal(one[0].n,1);
      return r.json.cashMoveId;
    };
    for(const [b,u,emp,old] of [[1,7,7,0],[2,8,8,0]]){
      const who=cookie(u,b);
      await funding(who,b,emp,75);await tip(who,b,emp,200,15);await sale(who,productBody(emp),'retail credit');
      const key=randomUUID(),bonus={empId:emp,branchId:b,date:today,amount:100,notes:'QA additional target',idempotencyKey:key};
      const endpoint='/api/admin/hr/employee-ledger/additional-target';
      status(await call(endpoint,who,'POST',bonus,{'idempotency-key':key}),201,'actual ordinary additional target');
      status(await call(endpoint,who,'POST',bonus,{'idempotency-key':key}),200,'ordinary target exact replay');
      const count=await query("SELECT COUNT(*) n FROM dbo.EmployeeExpenseAllocationSource WHERE BranchID="+b+" AND EmpID="+emp+" AND SourceKind=N'bonus'");assert.equal(count[0].n,1);
      const salaryEndpoint='/api/admin/hr/employee-ledger/monthly-salary/post';
      const salary={month:sourceMonth,empId:emp,postingDate:today,dryRun:false};
      status(await call(salaryEndpoint,who,'POST',salary),200,'actual monthly salary post');
      status(await call(salaryEndpoint,who,'POST',salary),200,'monthly salary exact replay');
      const salaryProof=await query("SELECT COUNT(*) n FROM dbo.EmployeeExpenseAllocationSource WHERE BranchID="+b+" AND EmpID="+emp+" AND SourceKind=N'monthly_salary' AND OriginalSliceMinor=5000");
      assert.equal(salaryProof[0].n,1);
      await ledger(who,b,emp,sourceMonth,old+33000);
      const rejected={expINID:b===1?110:120,paymentMethodId:1,amount:1,idempotencyKey:randomUUID()};
      const cashBefore=await sqlCash(b,today,today);
      status(await call('/api/expenses',who,'POST',rejected),409,'mapped legacy generic bypass blocked');
      const posting=(await query("SELECT TOP 1 PostingID FROM dbo.ProductTargetLedgerPosting WHERE BranchID="+b+" AND SellerEmpID="+emp+" AND Kind=N'credit'"))[0].PostingID;
      status(await call('/api/expenses',who,'POST',{...rejected,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:emp,expectedBranchId:b,purpose:'product',creditPostingId:Number(posting)}}),409,'parallel product payout blocked');
      status(await call('/api/admin/hr/employee-ledger/payout',who,'POST',{empId:emp,amount:1,expectedBalance:1,payrollMonth:sourceMonth,paymentMethodId:1,payoutDate:today,confirmedLedgerBranchId:b,idempotencyKey:randomUUID()}),409,'retired dues payout route blocked');
      assert.equal(await sqlCash(b,today,today),cashBefore);
      await draw(who,b,emp,205,[['employee_funding',7500],['tip',1500],['product_target',9000],['bonus',2500]]);
      // Verify actual retail paid projection from the unified expense, not a
      // separate payout. Product sale receipt 450, cost 250, earned 90, profit 110.
      Object.assign(totals[b],{products:45000,productCount:1,earned:9000,cogs:25000,productPaid:9000});
      await productDashboard(who,b);
      await ledger(who,b,emp,sourceMonth,old+12500);
      // Only verified remaining bonus slices are carried, never legacy rows.
      const carry='/api/admin/hr/employee-ledger/month-carryover';
      const prev=await call(carry+'?empId='+emp+'&branchId='+b+'&sourceMonth='+sourceMonth+'&destinationMonth='+destinationMonth+'&amount=50',who);status(prev,200,'generic carryover preview');
      const p={empId:emp,branchId:b,sourceMonth,destinationMonth,amount:50,expectedSourceBalance:prev.json.sourceBalance,expectedDestinationBalance:prev.json.destinationBalance,requestKey:randomUUID()};
      const moved=await call(carry,who,'POST',p);status(moved,201,'generic carryover');status(await call(carry,who,'POST',p),200,'generic carryover replay');
      const reversed={empId:emp,branchId:b,reference:moved.json.reference,reason:'QA exact carryover reversal'};
      status(await call(carry,who,'PATCH',reversed),200,'generic carryover reversal');status(await call(carry,who,'PATCH',reversed),200,'generic carryover reversal exact replay');
      await ledger(who,b,emp,sourceMonth,old+12500);await ledger(who,b,emp,destinationMonth,0);
      status(await call(carry,who,'POST',{...p,requestKey:randomUUID()}),201,'generic carryover genuine second operation after reversal');
      await ledger(who,b,emp,sourceMonth,old+7500);await ledger(who,b,emp,destinationMonth,5000);
      if(b===1){
        // Separate account has an unregistered historic 3000 credit. Never
        // attribute its expense to an invented source, nor edit the old credit.
        const original=await query("SELECT ID,Amount,EntryReason,RefType,RefID,Notes,IsVoided FROM dbo.TblEmpLedgerEntry WHERE EmpID=15 AND BranchID=1 AND RefType=N'FixtureOpeningSalary'");
        const ambiguousCash=await draw(who,1,15,1,[[null,100]]);
        assert.deepEqual(await query("SELECT ID,Amount,EntryReason,RefType,RefID,Notes,IsVoided FROM dbo.TblEmpLedgerEntry WHERE EmpID=15 AND BranchID=1 AND RefType=N'FixtureOpeningSalary'"),original);
        await ledger(who,1,15,sourceMonth,299900);
        const review=await query("SELECT SourceStatus FROM dbo.EmployeeExpenseAllocationEvent WHERE CashMoveID="+ambiguousCash);
        assert.equal(review[0].SourceStatus,'balance-reconciliation-required');
      }
      const readinessBefore=await query("SELECT (SELECT COUNT_BIG(*) FROM dbo.TblCashMove) cash,(SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry) ledger,(SELECT COUNT_BIG(*) FROM dbo.EmployeeExpenseAllocationEvent) events,(SELECT COUNT_BIG(*) FROM dbo.EmployeeExpenseAllocationSource) sources,(SELECT COUNT_BIG(*) FROM dbo.EmployeeExpenseAllocationLine) slices");
      const proof=await readiness(u,b);status(proof,200,'actual signed aggregate exact readiness');assert.ok(!['PositiveBalanceMinor','DebtBalanceMinor','CreditMinor','DebitMinor'].some(k=>Object.hasOwn(proof.json.screening,k)));
      assert.equal(proof.json.schemaState,'registered');assert.equal(proof.json.automaticAttributionReady,false);
      assert.equal(proof.json.exactEvidence.reconciledPositive,1);
      assert.equal(proof.json.exactEvidence.balanceReview,b===1?1:0);
      assert.equal(proof.json.exactEvidence.accounts,b===1?2:1);
      assert.ok(!Object.hasOwn(proof.json,'employeeId')&&!Object.hasOwn(proof.json.exactEvidence,'employeeIds'));
      assert.deepEqual(await query("SELECT (SELECT COUNT_BIG(*) FROM dbo.TblCashMove) cash,(SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry) ledger,(SELECT COUNT_BIG(*) FROM dbo.EmployeeExpenseAllocationEvent) events,(SELECT COUNT_BIG(*) FROM dbo.EmployeeExpenseAllocationSource) sources,(SELECT COUNT_BIG(*) FROM dbo.EmployeeExpenseAllocationLine) slices"),readinessBefore);
      console.log('SIGNED_AGGREGATE_READINESS_PASS',b,JSON.stringify(proof.json.exactEvidence));
      await closeDay(who,b,b===1?33400:33500,b===1?25900:26000);
    }
    // Continue the same guard-enabled fixture through every remaining day, across both
    // actual POS writers; verify and close each shift/day against independent cents.
    const monthCash={1:33400,2:33500};
    for(let i=1;i<numberDays;i++){
      await setupDay(i);
      if(i===Math.floor(numberDays/2)){await stop();await boot('extracted');}
      for(const [b,u,emp] of [[1,7,7],[2,8,8]]){
        const who=cookie(u,b),price=200+(i%7)*3+b;
        await sale(who,serviceBody(emp,price),'unified month service');
        const expected=minor(price);monthCash[b]+=expected;
        await treasury(who,b,today,today,expected);await closeDay(who,b,expected,expected);
      }
    }
    for(const [b,u,emp,old] of [[1,7,7,0],[2,8,8,0]]){
      await treasury(cookie(u,b),b,sourceMonth+'-01',end.toISOString().slice(0,10),monthCash[b]);
      await ledger(cookie(u,b),b,emp,sourceMonth,old+7500);
    }
    console.log('SIGNED_UNIFIED_FULL_MONTH_PASS',JSON.stringify({sourceMonth,days:numberDays,dayBranchAssertions:numberDays*2,monthCash}));
    setClock(destinationMonth+'-01');
    for(const [b,u,emp] of [[1,7,7],[2,8,8]]){
      const who=cookie(u,b);
      status(await call('/api/day/open',who,'POST'),201,'destination day open');
      status(await call('/api/shift/open',who,'POST',{shiftID:1}),201,'destination shift open');
      await funding(who,b,emp,15);
      await draw(who,b,emp,55,[['carryover',5000],['employee_funding',500]]);
      await ledger(who,b,emp,destinationMonth,1000);
      assert.equal(await sqlCash(b,today,today),-4000);
    }
    // A synthetic net-zero historical account must never be labelled fully
    // reconciled because two unlinked rows happen to cancel out.
    await batch("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,Notes,IsVoided,CreatedByUserID) VALUES(1,15,'"+today+"',N'credit',N'commission',10,'"+destinationMonth+"',N'FixtureUnlinkedZero',701,N'synthetic unlinked zero',0,7),(1,15,'"+today+"',N'debit',N'adjustment',10,'"+destinationMonth+"',N'FixtureUnlinkedZero',702,N'synthetic unlinked zero',0,7)");
    const zero=await readiness(7,1,destinationMonth);status(zero,200,'unlinked historical zero account needs review');assert.equal(zero.json.screening.ZeroAccounts,1);assert.equal(zero.json.exactEvidence.reconciledZeroOrDebt,0);assert.equal(zero.json.exactEvidence.balanceReview,1);
    // Even a genuinely positive, otherwise proven balance can hide an
    // unrelated equal unlinked credit/debit pair: no false 'reconciled positive'.
    await batch("INSERT dbo.TblEmpLedgerEntry(BranchID,EmpID,EntryDate,EntryDirection,EntryReason,Amount,PayrollMonth,RefType,RefID,Notes,IsVoided,CreatedByUserID) VALUES(1,7,'"+today+"',N'credit',N'commission',10,'"+destinationMonth+"',N'FixtureUnlinkedPositive',703,N'synthetic unlinked pair',0,7),(1,7,'"+today+"',N'debit',N'adjustment',10,'"+destinationMonth+"',N'FixtureUnlinkedPositive',704,N'synthetic unlinked pair',0,7)");
    const positive=await readiness(7,1,destinationMonth);status(positive,200,'positive with unlinked pair needs review');assert.equal(positive.json.screening.PositiveAccounts,1);assert.equal(positive.json.exactEvidence.reconciledPositive,0);assert.equal(positive.json.exactEvidence.balanceReview,2);
    await batch("UPDATE dbo.DrvoSchemaMigration SET Checksum=REPLICATE(N'0',64) WHERE MigrationId=70;");
    const wrong=await readiness(7,1,destinationMonth);status(wrong,200,'wrong registry checksum never source-proven');assert.equal(wrong.json.schemaState,'present-unregistered');assert.equal(wrong.json.exactEvidence,null);
    console.log('SIGNED_AGGREGATE_ZERO_POSITIVE_REVIEW_AND_WRONG_REGISTRY_PASS');
    console.log('SIGNED_UNIFIED_ACCOUNT_PASS: two real branches; one cash and ledger debit, source order, exact replay, prior unknown untouched, cross-period carryover first, no salary cap or visible purpose');
  } finally {await stop();if(pool)await pool.close();fs.rmSync(clockDir,{recursive:true,force:true});}
}


async function mainOwnershipRace(){
 let observer;
 try{
  pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();
  await seed();await require('./seed-normal-target-queue-schema.cjs')({batch,migrate});await monthSeed(false);
  const sa=process.env.CUT_CLUB_CLAIM_EPHEMERAL_SA_PASSWORD;assert.ok(sa);
  observer=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'sa',password:sa,options:{encrypt:false,trustServerCertificate:true},requestTimeout:10000}).connect();
  await boot('legacy','off');
  const snapshot=async()=> (await query("SELECT (SELECT COUNT_BIG(*) FROM dbo.TblCashMove) cash,(SELECT COUNT_BIG(*) FROM dbo.TblEmpLedgerEntry) ledger,(SELECT COUNT_BIG(*) FROM dbo.TreasuryMovementRegistry) registry,(SELECT COUNT_BIG(*) FROM dbo.PlatformOutbox) outbox"))[0];
  const who=cookie(7,1);let shiftProbe=101;
  for(const kind of ['income','expense']){
   for(const destinationBranch of [1,2,3]){
    const before=await snapshot(),holder=new sql.Transaction(pool);await holder.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    let pending,committed=false;
    try{
      const locked=await new sql.Request(holder).query("SELECT @@SPID spid;SELECT COUNT_BIG(*) n FROM dbo.TreasuryMovementRegistry WITH(TABLOCKX,HOLDLOCK);");
      const blocker=locked.recordsets[0][0].spid,requestId=randomUUID(),id=shiftProbe++;
      // Registry X lock is only in this disposable fixture. Wait for the
      // genuine signed request to be blocked AFTER its outside-TX admission.
      const payload=kind==='income'?{amount:10,paymentMethodId:1,expInId:208,expectedBranchId:1,expectedShiftMoveId:13,idempotencyKey:requestId,notes:'QA ownership race'}:
        {amount:10,paymentMethodId:1,expINID:110,idempotencyKey:requestId,employeeWithdrawal:{employeeId:7,expectedBranchId:1}};
      pending=call(kind==='income'?'/api/incomes':'/api/expenses',who,'POST',payload);
      let blocked=false;
      for(let attempt=0;attempt<150;attempt++){
        const q=await observer.request().input('blocker',sql.Int,blocker).query("SELECT COUNT_BIG(*) n FROM sys.dm_exec_requests WHERE blocking_session_id=@blocker AND wait_type LIKE N'LCK%';");
        if(Number(q.recordset[0].n)>0){blocked=true;break;}await new Promise(r=>setTimeout(r,100));
      }
      assert.equal(blocked,true,'signed route reached locked registry after initial admission');
      const day=destinationBranch*10+2;
      await new sql.Request(holder).query("UPDATE dbo.TblShiftMove SET Status=0,EndDate='"+today+"',EndTime=N'12:00' WHERE ID=13;SET IDENTITY_INSERT dbo.TblShiftMove ON; INSERT dbo.TblShiftMove(ID,NewDay,UserID,ShiftID,StartDate,StartTime,EndDate,EndTime,Status,BranchID,BusinessDayID) VALUES("+id+",'"+today+"',7,1,'"+today+"',N'12:00',NULL,NULL,1,"+destinationBranch+","+day+");SET IDENTITY_INSERT dbo.TblShiftMove OFF;");
      await holder.commit();committed=true;
      status(await pending,409,kind+' rejected after same/peer/foreign replacement shift');
      assert.deepEqual(await snapshot(),before,'rejected race creates no cash, ledger, registry or outbox');
      await batch("DELETE dbo.TblShiftMove WHERE ID="+id+";UPDATE dbo.TblShiftMove SET Status=1,EndDate=NULL,EndTime=NULL WHERE ID=13;");
      console.log('SIGNED_OWNERSHIP_RACE_PASS',kind,destinationBranch);
    }finally{if(!committed){await holder.rollback().catch(()=>{});if(pending)await pending.catch(()=>{});}}
   }
  }
  const income=await call('/api/incomes',who,'POST',{amount:10,paymentMethodId:1,expInId:208,expectedBranchId:1,expectedShiftMoveId:13,idempotencyKey:randomUUID(),notes:'QA stable ownership'});
  status(income,201,'stable actual income');
  const expense=await call('/api/expenses',who,'POST',{amount:10,paymentMethodId:1,expINID:110,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:7,expectedBranchId:1}});
  status(expense,201,'stable actual expense');
  const exact=await query("SELECT c.BranchID,c.BusinessDayID,c.ShiftMoveID,c.inOut FROM dbo.TblCashMove c WHERE ID IN("+Number(income.json.ID)+","+Number(expense.json.cashMoveId)+") ORDER BY c.ID");
  assert.deepEqual(exact,[{BranchID:1,BusinessDayID:12,ShiftMoveID:13,inOut:'in'},{BranchID:1,BusinessDayID:12,ShiftMoveID:13,inOut:'out'}]);
  console.log('SIGNED_OWNERSHIP_RACE_ALL_PASS');
 }finally{await stop();if(observer)await observer.close();if(pool)await pool.close();fs.rmSync(clockDir,{recursive:true,force:true});}
}

(process.argv.includes('ownership-race')?mainOwnershipRace():process.argv.includes('unified')?mainUnified():process.argv.includes('recon')?mainRecon():process.argv.includes('retry')?mainRetry():mainMonth()).catch(e=>{console.error('MONTH_ACCOUNTING_FAILED',e);process.exitCode=1});
