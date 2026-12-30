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

async function retryScenario(){
 await batch("CREATE VIEW dbo.vw_EmpLedgerGlobalBalance AS SELECT EmpID,SUM(CASE WHEN IsVoided=0 AND EntryDirection=N'credit' THEN Amount WHEN IsVoided=0 AND EntryDirection=N'debit' THEN -Amount ELSE 0 END) Balance FROM dbo.TblEmpLedgerEntry GROUP BY EmpID");
 await batch("IF COL_LENGTH('dbo.TblClient','Phone') IS NULL ALTER TABLE dbo.TblClient ADD Phone nvarchar(30) NULL;IF COL_LENGTH('dbo.TblEmp','Mobile') IS NULL ALTER TABLE dbo.TblEmp ADD Mobile nvarchar(30) NULL;IF COL_LENGTH('dbo.TblCashMove','EmpID') IS NULL ALTER TABLE dbo.TblCashMove ADD EmpID int NULL;ALTER TABLE dbo.TblCashMove ALTER COLUMN Notes nvarchar(500) NULL");
 await batch("INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(201,'"+tenant+"',N'ايرادات',N'تمويل من موظف'),(202,'"+tenant+"',N'ايرادات',N'تبس')");
 await batch("IF NOT EXISTS(SELECT 1 FROM dbo.TblPaymentMethods WHERE PaymentID=799) INSERT dbo.TblPaymentMethods(PaymentID,TenantId,PaymentMethod) VALUES(799,'"+tenant+"',N'QA Clearing pseudo');");
 await batch("INSERT dbo.TblPaymentMethods(PaymentID,TenantId,PaymentMethod) VALUES(797,'"+tenant+"',N'دفع متعدد - حساب تسوية'); INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES(10,1,0,1,1,'2020-01-01');");
 const who=cookie(12,4);
 // This fixture helper tests the actual HTTP header and body; both are sent independently.
 async function request(endpoint,who,body,key,header=key){
   const r=await fetch('http://127.0.0.1:5599'+endpoint,{method:'POST',headers:{'content-type':'application/json',cookie:who,...(header?{'Idempotency-Key':header}:{})},body:JSON.stringify({...body,...(key?{idempotencyKey:key}:{})}),signal:AbortSignal.timeout(120000)});
   return {status:r.status,json:await r.json()};
 }
 // A real dual-member with signed tenant A / branch4 cookie must not write to their open foreign shift.
 await batch("INSERT dbo.TenantMembership VALUES('13131313-1313-4313-8313-131313131313','"+other+"',12); INSERT dbo.TblUserBranchAccess(UserID,BranchID,IsDefault,CanOperate,CanViewReports,CanSwitch,IsActive,ValidFrom) VALUES(12,3,0,1,1,1,1,'2020-01-01'),(12,1,0,1,1,1,1,'2020-01-01'); INSERT dbo.TblPaymentMethods(PaymentID,TenantId,PaymentMethod) VALUES(798,'"+other+"',N'QA Foreign Cash'); UPDATE dbo.TblShiftMove SET Status=0 WHERE ID=33; UPDATE dbo.TblShiftMove SET BranchID=3,BusinessDayID=32 WHERE ID=43;");
 const snapshot=async()=> (await pool.request().query("SELECT (SELECT COUNT(*) FROM dbo.TblCashMove) cash,(SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry) ledger,(SELECT COUNT(*) FROM dbo.TreasuryMovementRegistry) registry,(SELECT COUNT(*) FROM dbo.TblNewDay WHERE BranchID=3) foreignDays,(SELECT CHECKSUM_AGG(BINARY_CHECKSUM(ID,Status,NewDay)) FROM dbo.TblNewDay WHERE BranchID=3) foreignDayState")).recordset[0];
 const beforeScope=await snapshot();
 const wrongTenant=await request('/api/pos/tips',who,{empId:9,invoiceTotal:200,amountPaid:215,paymentMethodId:798},randomUUID());
 status(wrongTenant,400,'signed tenant A with open shift B must deny');assert.equal(wrongTenant.json.code,'SHIFT_BRANCH_MISMATCH');
 assert.deepEqual(await snapshot(),beforeScope);
 // Also deny while the foreign day is stale: catch-up would otherwise inspect/mutate it.
 await batch("UPDATE dbo.TblNewDay SET NewDay=DATEADD(day,-1,NewDay) WHERE ID=32; UPDATE dbo.TblShiftMove SET NewDay=DATEADD(day,-1,NewDay),StartDate=DATEADD(day,-1,StartDate) WHERE ID=43;");
 const staleForeignBefore=await snapshot();
 const staleForeign=await request('/api/pos/tips',who,{empId:9,invoiceTotal:200,amountPaid:215,paymentMethodId:798},randomUUID());
 status(staleForeign,400,'foreign stale day must deny before catch-up');assert.equal(staleForeign.json.code,'SHIFT_BRANCH_MISMATCH');
 assert.deepEqual(await snapshot(),staleForeignBefore);
 await batch("UPDATE dbo.TblNewDay SET NewDay=DATEADD(day,1,NewDay) WHERE ID=32; UPDATE dbo.TblShiftMove SET NewDay=DATEADD(day,1,NewDay),StartDate=DATEADD(day,1,StartDate) WHERE ID=43;");
 assert.deepEqual(await snapshot(),beforeScope);
 await batch("UPDATE dbo.TblShiftMove SET BranchID=4,BusinessDayID=42 WHERE ID=43; UPDATE dbo.TblShiftMove SET Status=1 WHERE ID=33;");
 const wrongBranch=await request('/api/pos/tips',cookie(12,1),{empId:10,invoiceTotal:200,amountPaid:215,paymentMethodId:1},randomUUID());
 status(wrongBranch,400,'signed same-tenant branch mismatch must deny');assert.equal(wrongBranch.json.code,'SHIFT_BRANCH_MISMATCH');
 assert.deepEqual(await snapshot(),beforeScope);
 console.log('SIGNED_TIP_SCOPE_DENIAL_PASS',JSON.stringify({foreign:wrongTenant.status,staleForeign:staleForeign.status,peer:wrongBranch.status,unchanged:beforeScope}));
 for(const entry of [
   {kind:'employee_funding',reason:'employee_funding',endpoint:'/api/admin/hr/employee-ledger/employee-funding',amount:75,body:{empId:10,amount:75,date:today,paymentMethodId:1,notes:'one retry probe'},changed:{amount:76}},
   {kind:'employee_tip',reason:'tip',endpoint:'/api/pos/tips',amount:15,body:{empId:10,invoiceTotal:200,amountPaid:215,paymentMethodId:1},changed:{amountPaid:216}},
 ]){
   const {kind,reason,endpoint,amount,body,changed}=entry,key=randomUUID();
   const count=async()=>{const r=await pool.request().input('reason',sql.NVarChar(40),reason).input('kind',sql.NVarChar(40),kind).query(`
      SELECT COUNT(*) n,COALESCE(SUM(l.Amount),0) amount,COUNT(DISTINCT l.CashMoveID) distinctCash,COUNT(DISTINCT reg.Id) registry
      FROM dbo.TblEmpLedgerEntry l JOIN dbo.TblCashMove c ON c.ID=l.CashMoveID JOIN dbo.TreasuryMovementRegistry reg ON reg.CashMoveId=c.ID AND reg.Kind=@kind
      WHERE l.EmpID=10 AND l.BranchID=4 AND l.EntryReason=@reason AND l.IsVoided=0 AND c.BranchID=4
        AND c.inOut=N'in' AND c.EmpID=l.EmpID AND c.GrandTolal=l.Amount AND l.EntryDirection=N'credit'
        AND l.RefType=N'TblCashMove' AND l.RefID=c.ID AND c.PaymentMethodID=1
      `);const raw=await pool.request().input('reason',sql.NVarChar(40),reason).input('cat',sql.NVarChar(100),reason==='tip'?'تبس':'تمويل من موظف').query("SELECT (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE EmpID=10 AND BranchID=4 AND EntryReason=@reason AND IsVoided=0) rawLedger,(SELECT COUNT(*) FROM dbo.TblCashMove c JOIN dbo.TblExpINCat cat ON cat.ExpINID=c.ExpINID WHERE c.EmpID=10 AND c.BranchID=4 AND c.inOut=N'in' AND cat.CatName=@cat) rawCash");return {...r.recordset[0],...raw.recordset[0]};};
   assert.deepEqual(await count(),{n:0,amount:0,distinctCash:0,registry:0,rawLedger:0,rawCash:0});
   status(await request(endpoint,who,body,undefined,undefined),400,'missing request key');assert.deepEqual(await count(),{n:0,amount:0,distinctCash:0,registry:0,rawLedger:0,rawCash:0});
   status(await request(endpoint,who,body,key,randomUUID()),400,'header and body key conflict');
   for(const method of [799,797,1.5]){status(await request(endpoint,who,{...body,paymentMethodId:method},randomUUID()),400,'virtual clearing or fractional method');assert.deepEqual(await count(),{n:0,amount:0,distinctCash:0,registry:0,rawLedger:0,rawCash:0});}
   const beforeConfig=await snapshot();
   await batch("DELETE dbo.TblSettingValues WHERE Name=N'SplitClearingMethodID';");
   status(await request(endpoint,who,body,randomUUID()),400,'missing clearing config');
   assert.deepEqual(await snapshot(),beforeConfig);
   await batch("INSERT dbo.TblSettingValues VALUES(N'SplitClearingMethodID',799);");
   // Deliberately weaken only the disposable fixture schema for a duplicate
   // config adversarial case, then restore its PK before normal receipt tests.
   await batch("DECLARE @pk sysname=(SELECT name FROM sys.key_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblSettingValues') AND type=N'PK'); IF @pk IS NULL THROW 51991,'missing fixture settings PK',1; DECLARE @ddl nvarchar(max)=N'ALTER TABLE dbo.TblSettingValues DROP CONSTRAINT '+QUOTENAME(@pk); EXEC sys.sp_executesql @ddl; INSERT dbo.TblSettingValues VALUES(N'SplitClearingMethodID',800);");
   status(await request(endpoint,who,body,randomUUID()),400,'duplicate clearing config');assert.deepEqual(await snapshot(),beforeConfig);
   await batch("DELETE dbo.TblSettingValues WHERE Name=N'SplitClearingMethodID' AND Value=800; ALTER TABLE dbo.TblSettingValues ADD CONSTRAINT PK_QA_SettingsName PRIMARY KEY(Name);");
   const first=await request(endpoint,who,body,key);status(first,201,kind+' first post');
   const exact={n:1,amount,distinctCash:1,registry:1,rawLedger:1,rawCash:1};assert.deepEqual(await count(),exact);
   const same=await request(endpoint,who,body,key);status(same,200,kind+' replay');
   assert.equal(same.json.idempotentReplay,true);assert.equal(same.json.cashMoveId,first.json.cashMoveId);assert.equal(same.json.ledgerEntryId,first.json.ledgerEntryId);
   assert.equal(same.json.previousBalance,first.json.previousBalance);assert.equal(same.json.newBalance,first.json.newBalance);
   if(reason==='tip')assert.equal(same.json.tipWhatsApp,false);
   assert.deepEqual(await count(),exact);
   status(await request(endpoint,who,{...body,...changed},key),409,'same key changed financial payload');assert.deepEqual(await count(),exact);
   const distinct=await request(endpoint,who,body,randomUUID(),null);status(distinct,201,'distinct intentional receipt');assert.notEqual(distinct.json.cashMoveId,first.json.cashMoveId);
   const two={n:2,amount:2*amount,distinctCash:2,registry:2,rawLedger:2,rawCash:2};assert.deepEqual(await count(),two);
   const later=await request(endpoint,who,body,key);status(later,200,'immutable replay after subsequent receipt');assert.equal(later.json.newBalance,first.json.newBalance);
   const concurrent=randomUUID(),results=await Promise.all([request(endpoint,who,body,concurrent),request(endpoint,who,body,concurrent)]);
   assert.ok(results.some(x=>x.status===201));const three={n:3,amount:3*amount,distinctCash:3,registry:3,rawLedger:3,rawCash:3};assert.deepEqual(await count(),three);
   const confirm=await request(endpoint,who,body,concurrent);status(confirm,200,'concurrent identity stable retry');
   assert.deepEqual(await count(),three);
   // Same actor, same request, actual authorized switch to another branch:
   // conflict, never a second receipt. A genuinely new key remains allowed.
   const beforeSwitch=await snapshot();
   await batch("UPDATE dbo.TblShiftMove SET BranchID=1,BusinessDayID=12 WHERE ID=43;");
   const peer=await request(endpoint,cookie(12,1),body,undefined,key);
   status(peer,409,'same raw request after signed branch switch');assert.deepEqual(await snapshot(),beforeSwitch);
   const freshPeer=await request(endpoint,cookie(12,1),body,randomUUID());
   status(freshPeer,201,'new deliberate request in new branch');assert.notEqual(freshPeer.json.cashMoveId,first.json.cashMoveId);
   await batch("UPDATE dbo.TblShiftMove SET BranchID=4,BusinessDayID=42 WHERE ID=43;");
   assert.deepEqual(await count(),three);
   console.log('EMPLOYEE_CASH_IDEMPOTENCY_PASS',kind,JSON.stringify({one:exact,distinct:two,concurrent:three,firstStatus:first.status,replayStatus:same.status,concurrentStatuses:results.map(x=>x.status)}));
 }
}
async function main(){try{pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();await seed();await boot('legacy','off');await retryScenario();console.log('SIGNED_EMPLOYEE_CASH_RETRY_PASS');}finally{await stop();if(pool)await pool.close();}}
main().catch(e=>{console.error('SIGNED_EMPLOYEE_CASH_RETRY_FAILED',e);process.exitCode=1;});
