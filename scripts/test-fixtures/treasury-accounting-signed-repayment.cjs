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

async function snapshot(){return (await pool.request().query(`
 SELECT (SELECT COUNT(*) FROM dbo.TblCashMove WHERE BranchID=1) cashCount,
        (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE BranchID=1 AND EmpID=7) ledgerCount,
        (SELECT COALESCE(SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END),0) FROM dbo.TblEmpLedgerEntry WHERE BranchID=1 AND EmpID=7 AND IsVoided=0) balance,
        (SELECT COALESCE(SUM(CASE WHEN inOut=N'in' THEN GrandTolal ELSE -GrandTolal END),0) FROM dbo.TblCashMove WHERE BranchID=1 AND PaymentMethodID=1) drawerBalance
 `)).recordset[0];}
async function scenario(){
 await batch("IF COL_LENGTH('dbo.TblCashMove','EmpID') IS NULL ALTER TABLE dbo.TblCashMove ADD EmpID int NULL; ALTER TABLE dbo.TblCashMove ALTER COLUMN Notes nvarchar(500) NULL; IF COL_LENGTH('dbo.TblCashMove','IsPayrollDeduction') IS NULL ALTER TABLE dbo.TblCashMove ADD IsPayrollDeduction bit NULL; IF COL_LENGTH('dbo.TblCashMove','IsEmployeePayrollIncome') IS NULL ALTER TABLE dbo.TblCashMove ADD IsEmployeePayrollIncome bit NULL;");
 await batch("INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(150,'"+tenant+"',N'ايرادات',N'رد سلفة');");
 await batch("INSERT dbo.TblPaymentMethods(PaymentID,TenantId,PaymentMethod) VALUES(2,'"+tenant+"',N'QA Visa');IF NOT EXISTS(SELECT 1 FROM dbo.TblPaymentMethods WHERE PaymentID=799) INSERT dbo.TblPaymentMethods(PaymentID,TenantId,PaymentMethod) VALUES(799,'"+tenant+"',N'QA Clearing pseudo');");
 const who=cookie(7,1),repay='/api/admin/hr/employee-ledger/advance-repayment';
 const report=async (net,inflow,outflow)=>{const inc=await call('/api/incomes?fromDate='+today+'&toDate='+today,who);status(inc,200,'income summary');assert.equal(inc.json.summary.TotalIncome,inflow);const t=await call('/api/treasury/daily-summary?dateFrom='+today+'&dateTo='+today+'&expectedBranchId=1',who);status(t,200,'treasury summary');assert.deepEqual([t.json.summary.grandNet,t.json.summary.totalInflow,t.json.summary.totalOutflow],[net,inflow,outflow]);assert.equal(t.json.paymentMethods.find(x=>x.paymentMethodId===1)?.net,net);return inc.json;};
 const failures=[];
 const withdraw=await call('/api/expenses',who,'POST',{expINID:110,paymentMethodId:1,amount:100,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:7,expectedBranchId:1,purpose:'ordinary'}});
 status(withdraw,201,'ordinary prior withdrawal');const before=await snapshot();assert.equal(before.balance,-100);assert.equal(before.drawerBalance,-100);log('ordinary withdrawal 100 -> debt 100 and cash -100, linked ledger');await report(-100,0,100);
 const preview=await call(repay+'?empId=7&branchId=1',who);status(preview,200,'repayment preview');assert.equal(preview.json.outstandingDebt,100);
 const payload={empId:7,amount:40,paymentMethodId:1,date:today,idempotencyKey:randomUUID(),notes:'QA receipt'};
 for(const invalid of [{paymentMethodId:1.5},{paymentMethodId:799},{empId:7.4},{branchId:1.4}]){const bad=await call(repay,who,'POST',{...payload,...invalid,idempotencyKey:randomUUID()});status(bad,400,'strict repayment identity and real method');assert.deepEqual(await snapshot(),before);}
 log('repayment fractional employee/branch/method and configured clearing pseudo-method rejected');
 const forbidden=await call(repay,who,'POST',{...payload,branchId:3});assert.ok([400,401,403,404].includes(forbidden.status));assert.deepEqual(await snapshot(),before);
 const spoof=await call(repay,who,'POST',{...payload,branchId:1,BusinessDayID:32});assert.equal(spoof.status,400);assert.deepEqual(await snapshot(),before);
 const scoped=await call(repay,who,'POST',{...payload,branchId:1});
 if(scoped.status!==201){failures.push('documented branchId rejected: HTTP '+scoped.status+' '+JSON.stringify(scoped.json));console.error('ACCOUNTING_DEFECT_BRANCH_SELECTOR',scoped.status,JSON.stringify(scoped.json));}else { assert.equal(scoped.json.amount,40); }
 const prior=await snapshot();const tooMuch=await call(repay,who,'POST',{...payload,amount:101,idempotencyKey:randomUUID()});assert.equal(tooMuch.status,400);assert.deepEqual(await snapshot(),prior);
 const actual=scoped.status===201?scoped:await call(repay,who,'POST',payload);status(actual,201,'partial repayment');const after=await snapshot();assert.deepEqual(after,{cashCount:before.cashCount+1,ledgerCount:before.ledgerCount+1,balance:-60,drawerBalance:-60});log('partial repayment 40 links cash-in and credit, debt 60; overpayment blocked');await report(-60,40,100);
 const replay=await call(repay,who,'POST',payload);status(replay,200,'exact replay');assert.equal(replay.json.cashMoveId,actual.json.cashMoveId);assert.deepEqual(await snapshot(),after);log('exact replay no duplicate rows');
 const wrongMethod=await call(repay,who,'POST',{...payload,paymentMethodId:2});assert.ok([400,409].includes(wrongMethod.status));assert.deepEqual(await snapshot(),after);
 const changed=await call(repay,who,'POST',{...payload,amount:41});
 if(![400,409].includes(changed.status)){failures.push('changed payload with same key accepted HTTP '+changed.status);console.error('ACCOUNTING_DEFECT_CHANGED_REPLAY',changed.status);}assert.deepEqual(await snapshot(),after);
 const crossDay=new Date(today+'T00:00:00Z');crossDay.setUTCDate(crossDay.getUTCDate()-1);const yesterday=crossDay.toISOString().slice(0,10);await batch("INSERT dbo.TblNewDay(ID,NewDay,Status,BranchID) VALUES(912,'"+yesterday+"',0,1)");
 const pastCreate=await call(repay,who,'POST',{...payload,amount:1,date:yesterday,idempotencyKey:randomUUID()});assert.ok([400,409].includes(pastCreate.status));assert.deepEqual(await snapshot(),after);
 const offDay=await call(repay+'/void',who,'POST',{ledgerEntryId:actual.json.ledgerEntryId,date:yesterday,reason:'QA wrong day'});assert.ok([400,409].includes(offDay.status));assert.deepEqual(await snapshot(),after);
 await batch('UPDATE dbo.TblNewDay SET Status=0 WHERE ID=12');const todayClosed=await call(repay,who,'POST',{...payload,amount:1,idempotencyKey:randomUUID()});assert.ok([400,409].includes(todayClosed.status));assert.deepEqual(await snapshot(),after);const closed=await call(repay+'/void',who,'POST',{ledgerEntryId:actual.json.ledgerEntryId,date:today,reason:'QA closed day'});assert.ok([400,409].includes(closed.status));assert.deepEqual(await snapshot(),after);await batch('UPDATE dbo.TblNewDay SET Status=1 WHERE ID=12');
 const cancel=await call(repay+'/void',who,'POST',{ledgerEntryId:actual.json.ledgerEntryId,date:today,reason:'QA return same 40'});status(cancel,200,'repayment void');
 const cash=(await pool.request().input('o',sql.Int,actual.json.cashMoveId).input('r',sql.Int,cancel.json.reverseCashMoveId).query("SELECT ID,GrandTolal,inOut,PaymentMethodID,invDate,BusinessDayID,ReversalOfCashMoveId FROM dbo.TblCashMove WHERE ID IN (@o,@r) ORDER BY ID")).recordset;
 assert.equal(cash.length,2);assert.equal(cash[0].PaymentMethodID,1);const final=await snapshot();assert.equal(final.balance,-100);
 console.log('QA_REPAYMENT_REVERSAL',JSON.stringify({cash:cash.map(r=>({amount:r.GrandTolal,direction:r.inOut,method:r.PaymentMethodID,link:r.ReversalOfCashMoveId})),drawerBefore:before.drawerBalance,drawerAfter:final.drawerBalance,ledgerBefore:before.balance,ledgerAfter:final.balance}));
 if(cash[1].PaymentMethodID!==cash[0].PaymentMethodID||final.drawerBalance!==before.drawerBalance||cash[1].ReversalOfCashMoveId!==cash[0].ID||cash[1].GrandTolal!==-40||cash[1].inOut!=='in')failures.push('reversal lost original payment method and did not restore drawer');
 else log('void restored same-method drawer and employee balance');
 const voidedReplay=await call(repay,who,'POST',payload);assert.ok([400,409].includes(voidedReplay.status));assert.deepEqual(await snapshot(),final);
 const again=await call(repay+'/void',who,'POST',{ledgerEntryId:actual.json.ledgerEntryId,date:today,reason:'QA repeated void'});assert.ok([400,409].includes(again.status));assert.deepEqual(await snapshot(),final);
 await report(-100,0,100);log('signed income and daily treasury summaries, exact linked reversal, closed and different day create/void rejected, cross-tenant/ownership rejected, duplicate void rejected');
 const implicit=await call(repay,who,'POST',{...payload,amount:100,idempotencyKey:randomUUID()});status(implicit,201,'implicit signed branch repayment');const paid=await snapshot();assert.equal(paid.balance,0);assert.equal(paid.drawerBalance,0);await report(0,100,100);log('implicit signed branch full repayment zeroes ledger and method balance');
 const edit=await call('/api/incomes/'+implicit.json.cashMoveId,who,'PATCH',{dryRun:true,invDate:today,amount:101,expInId:150,paymentMethodId:1,notes:'QA illegal single-leg edit'});status(edit,409,'generic repayment edit denied');assert.deepEqual(await snapshot(),paid);
 const deleted=await call('/api/incomes/'+implicit.json.cashMoveId,who,'DELETE',{reason:'QA illegal single-leg delete'});status(deleted,409,'generic repayment delete denied');assert.deepEqual(await snapshot(),paid);log('signed generic income edit/delete refused without ledger or drawer changes');
 if(failures.length)throw Error('ACCOUNTING_DEFECTS: '+failures.join('; '));
}

async function proveTransfer(){
 const who=cookie(7,1);
 await batch("INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(151,'"+tenant+"',N'ايرادات',N'تحويل بين طرق الدفع'),(152,'"+tenant+"',N'مصروفات',N'تحويل بين طرق الدفع'),(153,'"+tenant+"',N'ايرادات',N'QA ordinary income');");
 const base=await snapshot();
 const income=await call('/api/incomes',who,'POST',{expInId:153,amount:200,paymentMethodId:1,notes:'QA shop receipt',idempotencyKey:randomUUID()});status(income,201,'ordinary income before transfer');
 const before=await snapshot();assert.equal(before.drawerBalance,base.drawerBalance+200);assert.equal(before.ledgerCount,base.ledgerCount);assert.equal(before.balance,base.balance);
 const payload={amount:50,fromPaymentMethodId:1,toPaymentMethodId:2,notes:'QA physical payment transfer',idempotencyKey:randomUUID()};
 const tr=await call('/api/treasury/transfer',who,'POST',payload);status(tr,200,'payment method transfer');
 assert.ok(tr.json.expenseId>0&&tr.json.incomeId>0);
 const after=await snapshot();assert.equal(after.drawerBalance,before.drawerBalance-50);assert.equal(after.cashCount,before.cashCount+2);assert.equal(after.ledgerCount,before.ledgerCount);
 const pair=(await pool.request().input('o',sql.Int,tr.json.expenseId).input('i',sql.Int,tr.json.incomeId).query("SELECT c.ID,c.inOut,c.GrandTolal,c.PaymentMethodID,c.BranchID,r.TransferGroupKey FROM dbo.TblCashMove c JOIN dbo.TreasuryMovementRegistry r ON r.CashMoveId=c.ID WHERE c.ID IN(@o,@i) ORDER BY c.ID")).recordset;
 assert.equal(pair.length,2);assert.ok(pair[0].TransferGroupKey&&pair[0].TransferGroupKey===pair[1].TransferGroupKey);assert.deepEqual(pair.map(x=>[x.inOut,x.GrandTolal,x.PaymentMethodID,x.BranchID]).sort(),[['in',50,2,1],['out',50,1,1]]);
 const retry=await call('/api/treasury/transfer',who,'POST',payload);status(retry,200,'transfer replay');assert.equal(retry.json.expenseId,tr.json.expenseId);assert.equal(retry.json.incomeId,tr.json.incomeId);assert.deepEqual(await snapshot(),after);
 const changed=await call('/api/treasury/transfer',who,'POST',{...payload,amount:51});assert.ok([400,409].includes(changed.status));assert.deepEqual(await snapshot(),after);
 const over=await call('/api/treasury/transfer',who,'POST',{...payload,amount:151,idempotencyKey:randomUUID()});assert.ok([400,409].includes(over.status));assert.deepEqual(await snapshot(),after);
 const report=await call('/api/treasury/daily-summary?dateFrom='+today+'&dateTo='+today+'&expectedBranchId=1&includeMovementTotals=1',who);status(report,200,'payment-method report');
 assert.equal(report.json.summary.grandNet,200);assert.equal(report.json.paymentMethods.find(x=>x.paymentMethodId===1).net,150);assert.equal(report.json.paymentMethods.find(x=>x.paymentMethodId===2).net,50);
 assert.deepEqual(report.json.movementTotals,{totalInflow:300,totalOutflow:100,internalTransferAmount:50});
 log('signed cash to Visa transfer: 200 total unchanged; cash 150/Visa 50, internal legs excluded from visible incoming/outgoing, replay/conflict/insufficient funds verified');
}
async function main(){try{pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();await seed();await boot('legacy','off');await scenario();await proveTransfer();console.log('SIGNED_TREASURY_REPAYMENT_PASS');}finally{await stop();if(pool)await pool.close();}}
main().catch(e=>{console.error('SIGNED_TREASURY_FAILED',e);process.exitCode=1;});
