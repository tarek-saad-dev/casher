// Actual signed HTTP against network-none synthetic SQL only; no live secrets/data.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn,execFileSync}=require('node:child_process'),{randomUUID,randomBytes,createHmac}=require('node:crypto'),sql=require('mssql');
const tenant='413d433e-f36b-1410-8820-009ec495c7e1',other='f13d433e-f36b-4410-8820-009ec495c7e1';
const secret=randomBytes(32).toString('hex'),password=process.env.CUT_CLUB_CLAIM_EPHEMERAL_AGENT_PASSWORD;
assert.equal(process.env.CI,'true');assert.equal(process.env.CASHER_PAYROLL_NETWORK_NONE,'1');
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
async function call(endpoint,who,method='GET',body,key){
 const r=await fetch('http://127.0.0.1:5599'+endpoint,{method,headers:{'content-type':'application/json',...(who?{cookie:who}:{}),...(key?{'idempotency-key':key}:{})},redirect:'manual',...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(120000)});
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
 CREATE TABLE dbo.TblRoles(RoleID int PRIMARY KEY,RoleKey nvarchar(50),IsActive bit); INSERT dbo.TblRoles VALUES(1,N'super_admin',1),(2,N'partner',1),(3,N'cashier',1),(4,N'manager',1);
 CREATE TABLE dbo.TblUserRoles(UserID int,RoleID int); INSERT dbo.TblUserRoles VALUES(7,1),(8,1),(9,2),(10,1),(11,3),(12,4);
 CREATE TABLE dbo.TblSystemPages(PageID int PRIMARY KEY,PageKey nvarchar(100),PagePath nvarchar(255),AccessMode nvarchar(30),IsActive bit);
 INSERT dbo.TblSystemPages VALUES(1,N'income.pos',N'/income/pos',N'roles',1),(2,N'treasury.daily',N'/treasury/daily',N'roles',1),(3,N'reports.partners',N'/admin/reports/partners',N'roles',1),(4,N'admin.hr',N'/admin/hr',N'roles',1),(5,N'expenses.main',N'/expenses',N'roles',1),(6,N'deductions.main',N'/deductions',N'roles',1);
 CREATE TABLE dbo.TblPageRoleAccess(PageID int,RoleID int,CanView bit); INSERT dbo.TblPageRoleAccess VALUES(3,2,1),(1,3,1),(2,3,1),(4,4,1);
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
 SET IDENTITY_INSERT dbo.TblEmp ON; INSERT dbo.TblEmp(EmpID,EmpName,TenantId,isActive,Job) VALUES(8,N'QA employee 2','${tenant}',1,N'barber'),(9,N'QA foreign seller','${other}',1,N'barber'),(10,N'QA other branch seller','${tenant}',1,N'barber'); SET IDENTITY_INSERT dbo.TblEmp OFF;
 CREATE TABLE dbo.TblEmpBranchAssignment(ID int IDENTITY PRIMARY KEY,EmpID int,BranchID int,IsHomeBranch bit,CanReceiveBookings bit,IsActive bit,EffectiveFrom date,EffectiveTo date NULL);
 INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES(7,1,1,1,1,'2020-01-01'),(8,2,1,1,1,'2020-01-01'),(9,3,1,1,1,'2020-01-01'),(10,4,1,1,1,'2020-01-01');
 ALTER TABLE dbo.TblinvServDetail ALTER COLUMN Qty decimal(8,2) NOT NULL;
 ALTER TABLE dbo.TblPro ADD ProNameAr nvarchar(100) NULL;
 ALTER TABLE dbo.TblCat ADD CatName nvarchar(200) NULL;
 INSERT dbo.TblCat(CatID,TenantId,CatType) VALUES(100,'${tenant}',N'pro');
 INSERT dbo.TblPro(ProID,TenantId,isDeleted,SPrice1,PPrice,ProType,Bonus,CatID,ProName) VALUES(100,'${tenant}',0,500,250,N'pro',0,100,N'QA product');
 ALTER TABLE dbo.TblCashMove ADD CONSTRAINT UQ_QA_CashMove UNIQUE(ID);
 ALTER TABLE dbo.TblExpCatEmpMap ADD ID int IDENTITY(1,1);
 SET IDENTITY_INSERT dbo.TblExpINCat ON; INSERT dbo.TblExpINCat(ExpINID,TenantId,ExpINType,CatName) VALUES(110,'${tenant}',N'مصروفات',N'QA employee 7'),(120,'${tenant}',N'مصروفات',N'QA employee 8'),(130,'${other}',N'مصروفات',N'QA outside foreign'),(140,'${tenant}',N'مصروفات',N'QA outside branch'); SET IDENTITY_INSERT dbo.TblExpINCat OFF;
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

async function prepareIdentity(){
 await batch("DROP TABLE dbo.TblEmp; CREATE TABLE dbo.TblEmp(EmpID INT IDENTITY(1,1) PRIMARY KEY,EmpName NVARCHAR(200),TenantId UNIQUEIDENTIFIER NOT NULL,EmploymentType nvarchar(20),PayrollMethod nvarchar(20),DayOffPolicy nvarchar(20),TargetCommissionPercent decimal(10,2),TargetMinSales decimal(10,2),IsPayrollEnabled bit,IsAttendanceExempt bit,DefaultCheckInTime time,DefaultCheckOutTime time,HireDate date,ManualHourlyRate decimal(10,4),DailyRate decimal(10,2),BaseSalary decimal(10,2),Salary decimal(10,2),SalaryType nvarchar(20)); SET IDENTITY_INSERT dbo.TblEmp ON; INSERT dbo.TblEmp(EmpID,EmpName,TenantId) VALUES(7,N'QA fixture employee','"+tenant+"'); SET IDENTITY_INSERT dbo.TblEmp OFF;");
 await batch("DROP TABLE dbo.TblExpINCat; CREATE TABLE dbo.TblExpINCat(ExpINID INT IDENTITY(1,1) PRIMARY KEY,TenantId uniqueidentifier NOT NULL,ExpINType nvarchar(30),CatName nvarchar(40)); ALTER TABLE dbo.TblExpCatEmpMap ADD Notes nvarchar(500),CreatedDate datetime,ModifiedDate datetime;");
}
async function read(sqlString){return (await pool.request().query(sqlString)).recordset;}
async function state(emp){
 const e=(await read("SELECT ISNULL(SUM(CASE WHEN EntryDirection=N'credit' THEN Amount ELSE -Amount END),0) AS balance,COUNT(*) AS rows FROM dbo.TblEmpLedgerEntry WHERE EmpID="+emp+" AND IsVoided=0"))[0];
 const c=(await read("SELECT COUNT(*) AS cash FROM dbo.TblCashMove"))[0];return {...e,...c};
}
async function provePayroll(){
 const who=cookie(7,1),name='QA employee '+randomUUID();
 const payload={empName:name,employmentType:'full_time',payrollMethod:'monthly',monthlySalary:7000,isPayrollEnabled:true,dayOffPolicy:'none'};
 const invalid=await call('/api/employees',who,'POST',{...payload,monthlySalary:0});status(invalid,400,'zero salary rejected');
 denied(await call('/api/employees',null,'POST',payload),'unauthenticated creation');
 const created=await call('/api/employees',who,'POST',payload);status(created,201,'actual create employee and assign monthly salary');const emp=created.json.EmpID,cat=created.json.AdvanceExpINID;assert.ok(emp>10&&cat>140);assert.ok(created.json.AdvanceCatName.endsWith('[#'+emp+']'));assert.ok(created.json.AdvanceCatName.length<=40);
 assert.deepEqual(await read("SELECT BaseSalary,PayrollMethod,IsPayrollEnabled FROM dbo.TblEmp WHERE EmpID="+emp),[{BaseSalary:7000,PayrollMethod:'monthly',IsPayrollEnabled:true}]);
 assert.deepEqual(await read("SELECT ExpINID,EmpID,TxnKind,IsActive FROM dbo.TblExpCatEmpMap WHERE EmpID="+emp),[{ExpINID:cat,EmpID:emp,TxnKind:'advance',IsActive:true}]);
 assert.deepEqual(await state(emp),{balance:0,rows:0,cash:0});log('actual signed HR employee create salary 7000, mapped expense category, no premature cash/ledger credit');
 // Record defects but continue independent scenarios. Do not claim these are allowed operations.
 const limited=await call('/api/employees',cookie(11,1),'POST',{...payload,empName:'QA unauthorized '+randomUUID()});
 denied(limited,'cashier cannot create employee or set salary');
 denied(await call('/api/employees',cookie(9,1),'POST',{...payload,empName:'QA partner denied'}),'partner cannot create employee');
 const managerCreate=await call('/api/employees',cookie(12,4),'POST',{...payload,empName:'QA authorized manager '+randomUUID()});status(managerCreate,201,'HR-page-authorized manager create preserved');
 const duplicate=await call('/api/employees',who,'POST',payload);
 status(duplicate,201,'same name employee can be created');assert.notEqual(duplicate.json.AdvanceExpINID,cat);log('same-name employees have separate advance categories by immutable employee identity');
 // Isolated synthetic branch assignment for real posting route.
 await batch("INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES("+emp+",1,1,1,1,'2020-01-01');");

 const duplicateID=Number(duplicate.json.EmpID);assert.ok(duplicateID!==emp);const duplicateCat=Number(duplicate.json.AdvanceExpINID);
 // finance-map edit must not allow foreign-tenant or another employee's category, even for a signed manager/admin.
 const fm='/api/admin/employees/'+emp+'/finance-map';
 assert.equal((await call(fm,cookie(11,1),'PATCH',{advanceExpINID:cat})).status,403);
 status(await call(fm,who,'PATCH',{advanceExpINID:String(cat)}),200,'existing exact own mapping via UI numeric string');
 status(await call(fm,who,'PATCH',{advanceExpINID:130}),400,'foreign tenant category denied');
 status(await call(fm,who,'PATCH',{advanceExpINID:duplicateCat}),409,'another employee advance category denied');
 assert.deepEqual(await read("SELECT ExpINID FROM dbo.TblExpCatEmpMap WHERE EmpID="+emp+" AND IsActive=1"),[{ExpINID:cat}]);
 // Simulate only historical ambiguous fixture data. Existing exact withdrawal must fail closed, not silently choose either owner.
 await batch("INSERT dbo.TblExpCatEmpMap(ExpINID,EmpID,TxnKind,IsActive) VALUES("+cat+","+duplicateID+",N'advance',1)");
 status(await call('/api/expenses/employee-withdrawal?employeeId='+emp+'&expectedBranchId=1',who),409,'legacy ambiguous category fails closed');
 await batch("UPDATE dbo.TblExpCatEmpMap SET IsActive=0 WHERE EmpID="+duplicateID+" AND ExpINID="+cat);
 log('foreign and duplicate finance mapping denied; legacy ambiguity blocked without altering original employee mapping');
 for(const [route,method,body] of [['/api/employees/'+emp,'PATCH',{empName:'QA denied'}],['/api/employees/'+emp,'DELETE',undefined],['/api/payroll/employees/'+emp+'/salary-settings','PUT',{dailyWage:1,isPayrollEnabled:true}],['/api/admin/employees/'+emp+'/profile','PATCH',{baseSalary:1}],['/api/admin/employees/'+emp+'/target-settings','PUT',{isEnabled:false,effectiveFrom:today}],['/api/admin/employees/'+emp+'/target-settings/plans/1','DELETE',undefined]]){
  denied(await call(route,cookie(11,1),method,body),'payroll mutation '+route);
 }
 log('signed cashier blocked on HR profile, salary, target, patch and deletion writers');
 // Explicit branch-local target plan: a signed admin whose active/authorized branch is 2
 // must not delete branch 1's plan for the same tenant-wide employee.
 await batch("CREATE TABLE dbo.TblEmpTargetPlan(ID int IDENTITY PRIMARY KEY,EmpID int,BranchID int,IsEnabled bit,InputBasis nvarchar(10),ConversionDays int,EffectiveFrom date,EffectiveTo date,Notes nvarchar(500),CreatedByUserID int,UpdatedByUserID int,CreatedAt datetime2,UpdatedAt datetime2); CREATE TABLE dbo.TblEmpTargetTier(ID int IDENTITY PRIMARY KEY,TargetPlanID int,InputStartAmount decimal(18,6),DailyStartAmount decimal(18,6),RatePercent decimal(9,6),SortOrder int); CREATE TABLE dbo.TblEmpDailyTarget(ID int IDENTITY PRIMARY KEY,TargetPlanID int); INSERT dbo.TblEmpTargetPlan(EmpID,BranchID,IsEnabled,InputBasis,ConversionDays,EffectiveFrom) VALUES("+emp+",1,1,N'monthly',26,'"+today.slice(0,7)+"-01')");
 let planId=(await read("SELECT ID FROM dbo.TblEmpTargetPlan WHERE EmpID="+emp))[0].ID;
 const planURL='/api/admin/employees/'+emp+'/target-settings/plans/'+planId;
 denied(await call(planURL,cookie(8,2),'DELETE'),'same tenant wrong branch target deletion');
 assert.equal((await read("SELECT ID FROM dbo.TblEmpTargetPlan WHERE ID="+planId)).length,1);
 status(await call(planURL,who,'DELETE'),200,'authorized branch target plan deletion');
 assert.equal((await read("SELECT ID FROM dbo.TblEmpTargetPlan WHERE ID="+planId)).length,0);log('target plan delete is confined to signed active branch');

 await batch("CREATE TABLE dbo.TblEmpBranchWorkDayClose(ID int IDENTITY PRIMARY KEY,BranchID int,WorkDate date,State nvarchar(20),ClosedAt datetime2,ClosedByUserID int,ReopenedAt datetime2,ReopenedByUserID int,ReopenReason nvarchar(200),CreatedAt datetime2,UpdatedAt datetime2,CreatedByUserID int,UpdatedByUserID int); CREATE TABLE dbo.TblPayrollMonth([Year] int,[Month] int,[Status] nvarchar(20));");
 const month=today.slice(0,7),next=new Date(today+'T00:00:00Z');next.setUTCMonth(next.getUTCMonth()+1,1);const dest=next.toISOString().slice(0,7);

 // Assign the fixture branch plan as a synthetic setup, then execute the actual salary posting route.
 await batch("CREATE TABLE dbo.TblEmpBranchPayrollPlan(PlanID int IDENTITY PRIMARY KEY,EmpID int,BranchID int,PayType nvarchar(20),MonthlySalary decimal(12,2),HourlyRate decimal(12,4),DailyRate decimal(12,2),EffectiveFrom date,EffectiveTo date,IsActive bit);");
 const salaryEndpoint='/api/admin/hr/employee-ledger/monthly-salary/post';
 const salaryCommand={month,empId:emp,postingDate:today,dryRun:true};
 const noAgreement=await call(salaryEndpoint,who,'POST',salaryCommand);status(noAgreement,200,'no branch payroll plan preview');assert.equal(noAgreement.json.counts.eligible,0);console.log('HR_SETUP_NOTE saved 7000 base salary requires separately effective branch agreement; salary preview sees no eligible row without it');
 await batch("INSERT dbo.TblEmpBranchPayrollPlan(EmpID,BranchID,PayType,MonthlySalary,EffectiveFrom,IsActive) VALUES("+emp+",1,N'monthly',7000,'"+month+"-01',1)");
 const salaryPreview=await call(salaryEndpoint,who,'POST',{...salaryCommand,empId:String(emp)});status(salaryPreview,200,'actual salary preview');assert.equal(salaryPreview.json.totalAmount,7000);assert.equal(salaryPreview.json.counts.eligible,1);assert.deepEqual(await state(emp),{balance:0,rows:0,cash:0});
 denied(await call(salaryEndpoint,cookie(11,1),'POST',{...salaryCommand,dryRun:false}),'cashier salary post');
 const posted=await call(salaryEndpoint,who,'POST',{...salaryCommand,dryRun:false});status(posted,200,'actual monthly salary credit');assert.equal(posted.json.counts.inserted,1);assert.equal(posted.json.counts.errors,0);assert.deepEqual(await state(emp),{balance:7000,rows:1,cash:0});
 const salaryRetry=await call(salaryEndpoint,who,'POST',{...salaryCommand,dryRun:false});status(salaryRetry,200,'salary posting replay');assert.equal(salaryRetry.json.counts.alreadyPosted,1);assert.deepEqual(await state(emp),{balance:7000,rows:1,cash:0});
 assert.deepEqual(await read("SELECT Amount,EntryReason,EntryDirection,CashMoveID FROM dbo.TblEmpLedgerEntry WHERE EmpID="+emp),[{Amount:7000,EntryReason:'monthly_salary',EntryDirection:'credit',CashMoveID:null}]);log('actual signed monthly salary preview/post/retry: exactly one 7000 credit, cash unchanged');
 const before=await state(emp);assert.deepEqual(before,{balance:7000,rows:1,cash:0});
 const debit={employeeId:emp,entryDate:today,amount:2000,notes:'QA synthetic payroll deduction'};
 const key=randomUUID(),ded=await call('/api/deductions',who,'POST',debit,key);status(ded,201,'deduction');assert.equal(ded.json.cashMoveId,null);assert.deepEqual(await state(emp),{balance:5000,rows:2,cash:0});
 const retry=await call('/api/deductions',who,'POST',debit,key);status(retry,200,'deduction replay');assert.equal(retry.json.ledgerEntryId,ded.json.ledgerEntryId);assert.deepEqual(await state(emp),{balance:5000,rows:2,cash:0});
 status(await call('/api/deductions',who,'POST',{...debit,amount:2001},key),409,'changed replay conflict');
 status(await call('/api/deductions',cookie(8,2),'POST',debit,randomUUID()),403,'foreign branch deduction');
 status(await call('/api/deductions',who,'POST',{...debit,paymentMethodId:1},randomUUID()),400,'cash field rejected');
 log('deduct 2000 from posted 7000 => 5000; no cash movement; exact replay and branch/field rejection');
 const edit={...debit,amount:1500,originalId:ded.json.ledgerEntryId,expectedAmount:2000};let updated=await call('/api/deductions',who,'PUT',edit,randomUUID());status(updated,201,'deduction edit');assert.deepEqual(await state(emp),{balance:5500,rows:2,cash:0});
 const cancel={...debit,amount:1500,originalId:updated.json.ledgerEntryId,expectedAmount:1500};let cancelled=await call('/api/deductions',who,'DELETE',cancel,randomUUID());status(cancelled,200,'deduction void');assert.deepEqual(await state(emp),{balance:7000,rows:1,cash:0});log('edit 2000 -> 1500 increases payable to 5500; void restores 7000, no cash movement');
 status(await call('/api/deductions',who,'POST',debit,randomUUID()),201,'final deduction');
 const withdraw={expINID:cat,paymentMethodId:1,amount:3000,idempotencyKey:randomUUID(),employeeWithdrawal:{employeeId:emp,expectedBranchId:1,purpose:'ordinary'}};
 let paid=await call('/api/expenses',who,'POST',withdraw);status(paid,201,'ordinary withdrawal');assert.deepEqual(await state(emp),{balance:2000,rows:3,cash:1});
 const repeat=await call('/api/expenses',who,'POST',withdraw);status(repeat,200,'ordinary expense replay');assert.equal(repeat.json.cashMoveId,paid.json.cashMoveId);assert.deepEqual(await state(emp),{balance:2000,rows:3,cash:1});
 assert.deepEqual(await read("SELECT c.GrandTolal,c.inOut,l.Amount,l.EntryReason,l.EntryDirection FROM dbo.TblCashMove c JOIN dbo.TblEmpLedgerEntry l ON c.ID=l.CashMoveID WHERE c.ID="+Number(paid.json.cashMoveId)),[{GrandTolal:3000,inOut:'out',Amount:3000,EntryReason:'advance',EntryDirection:'debit'}]);log('ordinary withdrawal 3000: one cash out + one debit, balance 2000, retry no duplicate');
 const endpoint='/api/admin/hr/employee-ledger/month-carryover';
 const url=endpoint+'?empId='+emp+'&branchId=1&sourceMonth='+month+'&destinationMonth='+dest+'&amount=2000';
 const preview=await call(url,who);status(preview,200,'ordinary carryover preview');assert.equal(preview.json.sourceBalance,2000);assert.equal(preview.json.destinationBalance,0);
 const move={empId:emp,branchId:1,sourceMonth:month,destinationMonth:dest,amount:2000,expectedSourceBalance:2000,expectedDestinationBalance:0,requestKey:randomUUID(),purpose:'ordinary'};
 const carried=await call(endpoint,who,'POST',move);status(carried,201,'ordinary carryover');assert.deepEqual(await state(emp),{balance:2000,rows:5,cash:1});
 const again=await call(endpoint,who,'POST',move);status(again,200,'carryover replay');assert.equal(again.json.reference,carried.json.reference);assert.deepEqual(await state(emp),{balance:2000,rows:5,cash:1});
 const entries=await read("SELECT PayrollMonth,EntryDirection,Amount,CashMoveID FROM dbo.TblEmpLedgerEntry WHERE RefType=N'"+carried.json.reference+"'");
 assert.equal(entries.length,2);assert.ok(entries.some(e=>e.PayrollMonth===month&&e.EntryDirection==='debit'&&e.Amount===2000&&e.CashMoveID===null));assert.ok(entries.some(e=>e.PayrollMonth===dest&&e.EntryDirection==='credit'&&e.Amount===2000&&e.CashMoveID===null));log('ordinary 2000 carryover source debit destination credit, no actual cash, retry no duplicate');
 const rev=await call(endpoint,who,'PATCH',{empId:emp,branchId:1,reference:carried.json.reference,reason:'QA reversal'});status(rev,200,'ordinary carryover reversal');assert.deepEqual(await state(emp),{balance:2000,rows:7,cash:1});
 await batch("INSERT dbo.TblPayrollMonth VALUES("+Number(month.slice(0,4))+","+Number(month.slice(5))+",N'closed')");
 status(await call(endpoint,who,'POST',{...move,requestKey:randomUUID()}),409,'closed month carryover rejected');
 assert.deepEqual(await state(emp),{balance:2000,rows:7,cash:1});log('compensating rollover reversal plus closed month guard; cash unchanged');
 // Deliberately probe unsafe requests in the same isolated DB with a separate, not-yet-posted employee.
 const second=await call('/api/employees',who,'POST',{...payload,empName:'QA guards '+randomUUID()});status(second,201,'guard employee');const probe=Number(second.json.EmpID);
 await batch("INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES("+probe+",1,1,1,1,'2020-01-01'); INSERT dbo.TblEmpBranchPayrollPlan(EmpID,BranchID,PayType,MonthlySalary,EffectiveFrom,IsActive) VALUES("+probe+",1,N'monthly',1000,'"+month+"-01',1)");
 let pre=await state(probe);
 const closedSalary=await call(salaryEndpoint,who,'POST',{month,empId:probe,postingDate:today,dryRun:false});
 let post=await state(probe);status(closedSalary,400,'closed month salary blocked');assert.deepEqual(pre,post);
 await batch("UPDATE dbo.TblPayrollMonth SET [Status]=N'open'");
 pre=await state(probe);
 const future=await call(salaryEndpoint,who,'POST',{month:dest,empId:probe,dryRun:false});
 post=await state(probe);status(future,400,'future month salary blocked');assert.deepEqual(pre,post);
 const third=await call('/api/employees',who,'POST',{...payload,empName:'QA invalid id guard '+randomUUID()});status(third,201,'guard employee 2');const probe2=Number(third.json.EmpID);
 await batch("INSERT dbo.TblEmpBranchPayrollPlan(EmpID,BranchID,PayType,MonthlySalary,EffectiveFrom,IsActive) VALUES("+probe2+",1,N'monthly',1000,'"+month+"-01',1)");
 pre=await state(probe2);
 const invalidScope=await call(salaryEndpoint,who,'POST',{month,postingDate:today,empId:'not-an-id',dryRun:false});
 post=await state(probe2);status(invalidScope,400,'invalid employee input does not become bulk');assert.deepEqual(pre,post);log('closed/future monthly salary and invalid selector fail without writes');

 // Separate branch cohort: force a deterministic second-row conflict after
 // first credit. The production bulk writer intentionally commits valid rows
 // and returns per-row errors; ensure real posted amount is not the proposal.
 const otherWho=cookie(8,2);
 const one=await call('/api/employees',otherWho,'POST',{...payload,empName:'QA partial first '+randomUUID()});status(one,201,'partial employee 1');
 const two=await call('/api/employees',otherWho,'POST',{...payload,empName:'QA partial second '+randomUUID()});status(two,201,'partial employee 2');
 const e1=Number(one.json.EmpID),e2=Number(two.json.EmpID);assert.ok(e2>e1);
 await batch("INSERT dbo.TblEmpBranchAssignment(EmpID,BranchID,IsHomeBranch,CanReceiveBookings,IsActive,EffectiveFrom) VALUES("+e1+",2,1,1,1,'2020-01-01'),("+e2+",2,1,1,1,'2020-01-01'); INSERT dbo.TblEmpBranchPayrollPlan(EmpID,BranchID,PayType,MonthlySalary,EffectiveFrom,IsActive) VALUES("+e1+",2,N'monthly',1000,'"+month+"-01',1),("+e2+",2,N'monthly',2000,'"+month+"-01',1)");
 await batch("CREATE TRIGGER dbo.QA_PartialPayrollConflict ON dbo.TblEmpLedgerEntry AFTER INSERT AS BEGIN SET NOCOUNT ON; IF EXISTS(SELECT 1 FROM inserted WHERE EmpID="+e1+" AND EntryReason=N'monthly_salary') UPDATE dbo.TblEmpBranchPayrollPlan SET MonthlySalary=2500 WHERE EmpID="+e2+" AND BranchID=2; END");
 const partial=await call(salaryEndpoint,otherWho,'POST',{month,postingDate:today,dryRun:false});status(partial,200,'partial bulk salary');
 assert.equal(partial.json.totalAmount,3000);assert.equal(partial.json.counts.inserted,1);assert.equal(partial.json.counts.errors,1);
 assert.equal((await state(e1)).balance,1000);assert.equal((await state(e2)).balance,0);
 assert.ok(partial.json.rows.some(r=>r.empId===e2&&r.status==='error'&&r.error));
 assert.equal(partial.json.postedAmount,1000,'actual posted amount must reflect committed entries, not the candidate sum');
 log('partial bulk salary 3000 proposed, 1000 posted, 1 failed row explicit with no second credit');

}
async function main(){try{pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:60000}).connect();await prepareIdentity();await seed();await boot('legacy');await provePayroll();console.log('PAYROLL_SIGNED_ACCEPTANCE_FINISHED');}finally{await stop();if(pool)await pool.close();}}
main().catch(e=>{console.error('PAYROLL_SIGNED_FAILED',e);process.exitCode=1;});
