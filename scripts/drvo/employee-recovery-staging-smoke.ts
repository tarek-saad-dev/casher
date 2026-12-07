import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import sql from 'mssql';
import { purgeSmokeTenant } from './smokeTenantPurge';

const base = 'http://127.0.0.1:5500';
const tag = 'QA-EP-' + crypto.randomBytes(6).toString('hex').toUpperCase();
const password = crypto.randomBytes(24).toString('hex');
const accounts = ['A','B'].map(letter => {
  const phone = '010' + crypto.randomInt(10000000, 99999999);
  const normalized = '20' + phone.slice(1);
  const businessName = tag + '-' + letter;
  const digest = crypto.createHash('sha256').update(normalized+'|'+businessName).digest('hex').slice(0,10).toUpperCase();
  return { phone, normalized, businessName, tenantCode:'DRVO_'+digest, login:'u'+normalized, attempted:false };
});
async function assertDb(pool:sql.ConnectionPool){
  const r=await pool.request().query('SELECT DB_NAME() db,SUSER_SNAME() login');
  assert.equal(r.recordset[0].db,'last132_agent');
  assert.equal(String(r.recordset[0].login).toLowerCase(),'drvo_agent');
}
async function main(){
  assert.equal(process.env.DB_DATABASE,'last132_agent');
  assert.equal(process.env.CLOUD_DB_NAME,'last132_agent');
  assert.equal(process.env.LOCAL_DB_NAME,'last132_agent');
  assert.equal(process.env.PUBLIC_SIGNUP_OTP_REQUIRED,'false');
  assert.ok(process.env.DRVO_STAGING_DB_PASSWORD);
  assert.notEqual(accounts[0].phone,accounts[1].phone);
  const pool=await new sql.ConnectionPool({server:'127.0.0.1',port:14330,database:'last132_agent',user:'drvo_agent',password:process.env.DRVO_STAGING_DB_PASSWORD!,options:{encrypt:false,trustServerCertificate:true},requestTimeout:120000}).connect();
  let verified=false;
  try{
    await assertDb(pool);verified=true;
    for(const a of accounts){
      const result=await pool.request().input('phone',sql.NVarChar(32),a.normalized).input('code',sql.NVarChar(64),a.tenantCode).input('login',sql.NVarChar(50),a.login).query(`
        SELECT (SELECT COUNT(*) FROM dbo.PublicSignupRegistration WHERE PhoneNormalized=@phone)
          +(SELECT COUNT(*) FROM dbo.Tenant WHERE Code=@code)
          +(SELECT COUNT(*) FROM dbo.TblUser WHERE loginName=@login) AS n;
      `);
      assert.equal(Number(result.recordset[0].n),0,'Synthetic identity collision; refuse before any signup');
    }
    const schema=await pool.request().query("SELECT OBJECT_ID(N'dbo.TblEmployeePortalAccount', N'U') AS id, COL_LENGTH(N'dbo.TblEmployeePortalAccount',N'UpdatedAt') AS updatedAt, COL_LENGTH(N'dbo.TblEmployeePortalAccount',N'CreatedAt') AS createdAt");
    const columns=schema.recordset[0];
    assert.ok(columns.id,'Staging table dbo.TblEmployeePortalAccount missing; existing migration db/migrations/create-employee-portal-accounts.sql requires operator approval; no migration attempted');
    assert.ok(columns.updatedAt&&columns.createdAt,'Staging employee portal credential timestamp columns missing; no migration attempted');
    const admin='/api/admin/hr/employee-portal-accounts';
    const employee='/api/employee-portal';
    async function call(path:string,method='GET',cookie?:string,data?:unknown){
      return fetch(base+path,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)}),redirect:'manual',signal:AbortSignal.timeout(120000)});
    }
    // The actual settings route checks identity and forced password change before
    // validating the request. An empty body can never change any username.
    // This avoids interpreting Next.js streamed page redirects as HTTP status codes.
    async function checkSession(cookie:string,status:401|403|400,code:string){
      const response=await call(employee+'/change-username','POST',cookie,{});
      assert.equal(response.status,status,'Employee session authorization gate');
      assert.equal((await response.json()).error,code,'Employee session authorization reason');
    }
    function session(response:Response,name:string){
      assert.equal(response.status,200,'Expected successful login');
      const raw=response.headers.getSetCookie().find(x=>x.startsWith(name+'='));
      assert.ok(raw,'Expected session cookie');
      assert.match(raw,/HttpOnly/i);
      return raw.split(';')[0];
    }
    const registered:Array<{tenantId:string;cookie:string;empId:number;username:string;employeeCookie:string;initialHash:string}>=[];
    for(const [i,a] of accounts.entries()){
      const username='qa_ep_'+crypto.randomBytes(12).toString('hex');
      const collision=await pool.request().input('login',sql.NVarChar(100),username).query('SELECT COUNT(*) n FROM dbo.TblEmployeePortalAccount WHERE LoginName=@login');
      assert.equal(Number(collision.recordset[0].n),0,'Synthetic employee login collision');
      a.attempted=true;
      const response=await call('/api/public/signup/complete','POST',undefined,{industry:'salon',needs:[],contactName:a.businessName,businessName:a.businessName,phone:a.phone,email:null,password,startMode:'real'});
      assert.equal(response.status,201);
      const data=await response.json();
      assert.equal(data.tenantCode,a.tenantCode);
      assert.equal(data.ownerLoginName,a.login);
      const cookie=session(await call('/api/auth/login','POST',undefined,{loginName:a.login,password}),'pos_session');
      const row=await pool.request().input('code',sql.NVarChar(64),a.tenantCode).query('SELECT TenantId FROM dbo.Tenant WHERE Code=@code AND Code<>N\'CASHER_BOOT\'');
      assert.equal(row.recordset.length,1);
      const tenantId=String(row.recordset[0].TenantId);
      const employeeName=tag+'-EMP-'+i;
      const setup=await call('/api/tenant/onboarding/setup-data','POST',cookie,{action:'employee',name:employeeName,job:'حلاق'});
      assert.ok(setup.status>=200&&setup.status<300,'Synthetic employee creation: '+setup.status);
      const emp=await pool.request().input('tenant',sql.UniqueIdentifier,tenantId).input('name',sql.NVarChar(200),employeeName).query('SELECT EmpID FROM dbo.TblEmp WHERE TenantId=@tenant AND EmpName=@name AND isActive=1');
      assert.equal(emp.recordset.length,1);
      const empId=Number(emp.recordset[0].EmpID);
      const create=await call(admin,'POST',cookie,{empId,username,password});
      assert.equal(create.status,200,'Tenant owner employee portal creation');
      const initial=await pool.request().input('tenant',sql.UniqueIdentifier,tenantId).input('id',sql.Int,empId).query('SELECT PasswordHash,LoginName FROM dbo.TblEmployeePortalAccount WHERE TenantId=@tenant AND EmpID=@id');
      assert.equal(initial.recordset.length,1);
      assert.equal(initial.recordset[0].LoginName,username);
      const employeeCookie=session(await call(employee+'/login','POST',undefined,{username,password}),'cut_employee_portal');
      await checkSession(employeeCookie,403,'PASSWORD_CHANGE_REQUIRED');
      registered.push({tenantId,cookie,empId,username,employeeCookie,initialHash:String(initial.recordset[0].PasswordHash)});
    }
    const [A,B]=registered;
    assert.notEqual(A.tenantId,B.tenantId);
    assert.notEqual(A.empId,B.empId);
    const resetBody={empId:A.empId,confirm:'RESET_EMPLOYEE_PASSWORD'};
    assert.equal((await call(admin+'/reset-password','POST',undefined,resetBody)).status,401);
    assert.equal((await call(admin+'/reset-password','POST',B.cookie,resetBody)).status,404,'Other tenant target denied');
    const retired=await call(admin+'/reset-all','POST',A.cookie,{confirm:'RESET_ALL_EMPLOYEE_LOGINS'});
    assert.equal(retired.status,409);
    assert.equal((await retired.json()).error,'BULK_RESET_RETIRED');
    async function account(target:typeof A){
      const r=await pool.request().input('tenant',sql.UniqueIdentifier,target.tenantId).input('id',sql.Int,target.empId).query('SELECT PasswordHash,MustChangePassword,LoginName FROM dbo.TblEmployeePortalAccount WHERE TenantId=@tenant AND EmpID=@id');
      assert.equal(r.recordset.length,1);
      return r.recordset[0];
    }
    assert.ok((await account(A)).PasswordHash===A.initialHash,'Denied or retired operation must not change target hash');
    const reset=await call(admin+'/reset-password','POST',A.cookie,resetBody);
    assert.equal(reset.status,200);
    assert.equal(reset.headers.get('cache-control'),'no-store');
    const issued=await reset.json();
    assert.equal(issued.empId,A.empId);
    assert.ok(typeof issued.temporaryPassword==='string'&&/^[A-Za-z0-9_-]{24}$/.test(issued.temporaryPassword),'Unique temporary password format');
    const changed=await account(A);
    assert.equal(changed.LoginName,A.username);
    assert.equal(Boolean(changed.MustChangePassword),true);
    assert.ok(changed.PasswordHash!==A.initialHash&&changed.PasswordHash!==issued.temporaryPassword,'Only changed hash persisted');
    await checkSession(A.employeeCookie,401,'UNAUTHORIZED');
    const staleChange=await call(employee+'/change-password','POST',A.employeeCookie,{current:issued.temporaryPassword,next:crypto.randomBytes(24).toString('hex')});
    assert.equal(staleChange.status,400,'Stale cookie cannot change password even with valid current credential');
    assert.equal((await staleChange.json()).error,'PASSWORD_CHANGE_FAILED');
    assert.ok((await account(A)).PasswordHash===changed.PasswordHash,'Stale session must not mutate credential');
    assert.equal((await call(employee+'/login','POST',undefined,{username:A.username,password})).status,401,'Old password rejected');
    const temporaryCookie=session(await call(employee+'/login','POST',undefined,{username:A.username,password:issued.temporaryPassword}),'cut_employee_portal');
    await checkSession(temporaryCookie,403,'PASSWORD_CHANGE_REQUIRED');
    const replacement=crypto.randomBytes(24).toString('hex');
    const change=await call(employee+'/change-password','POST',temporaryCookie,{current:issued.temporaryPassword,next:replacement});
    assert.equal(change.status,200);
    assert.equal(Boolean((await account(A)).MustChangePassword),false);
    await checkSession(temporaryCookie,401,'UNAUTHORIZED');
    const afterReplacement=await account(A);
    const staleTemporaryChange=await call(employee+'/change-password','POST',temporaryCookie,{current:replacement,next:crypto.randomBytes(24).toString('hex')});
    assert.equal(staleTemporaryChange.status,400,'Temporary session cannot mutate replacement credential');
    assert.equal((await staleTemporaryChange.json()).error,'PASSWORD_CHANGE_FAILED');
    assert.ok((await account(A)).PasswordHash===afterReplacement.PasswordHash,'Replayed temporary cookie must not mutate credential');
    assert.equal((await call(employee+'/login','POST',undefined,{username:A.username,password:issued.temporaryPassword})).status,401);
    const newCookie=session(await call(employee+'/login','POST',undefined,{username:A.username,password:replacement}),'cut_employee_portal');
    await checkSession(newCookie,400,'INVALID_INPUT');
    assert.ok((await account(B)).PasswordHash===B.initialHash,'Independent tenant credential unchanged');
    await checkSession(B.employeeCookie,403,'PASSWORD_CHANGE_REQUIRED');
    console.log('PASS actual tenant-scoped reset, retired bulk reset, unchanged other tenant credential and session');
    console.log('PASS actual employee temporary login, forced-change API gate, old password and both stale cookie replays denied even with correct current password, replacement login');
  }finally{
    {
      // Stop this runner's isolated app before cleanup, including an interrupted signup.
      const pid=Number(process.env.ONBOARDING_QA_APP_PID);
      if(Number.isInteger(pid)&&pid>1){
        try{process.kill(-pid,'SIGTERM');}catch(err:any){if(err.code!=='ESRCH')throw err;}
      }
      try{
        if(verified){
          await assertDb(pool);
          for(const a of accounts.filter(x=>x.attempted)){
            const result=await pool.request().input('phone',sql.NVarChar(32),a.normalized).input('code',sql.NVarChar(64),a.tenantCode).query(`
              SELECT r.BusinessName AS registeredName,r.TenantId AS registeredId,t.TenantId AS actualId,t.Name AS actualName
              FROM (SELECT 1 AS n) seed
              LEFT JOIN dbo.PublicSignupRegistration r ON r.PhoneNormalized=@phone
              LEFT JOIN dbo.Tenant t ON t.Code=@code;
            `);
            const row=result.recordset[0];
            if(row.registeredName!=null)assert.equal(row.registeredName,a.businessName,'Refuse unrelated registration cleanup');
            if(row.actualId){
              assert.equal(row.actualName,a.businessName,'Refuse unrelated tenant cleanup');
              if(row.registeredId)assert.equal(String(row.registeredId).toLowerCase(),String(row.actualId).toLowerCase());
              await purgeSmokeTenant(pool,a.tenantCode);
            }
            await pool.request().input('phone',sql.NVarChar(32),a.normalized).input('name',sql.NVarChar(200),a.businessName).query('DELETE FROM dbo.PublicSignupRegistration WHERE PhoneNormalized=@phone AND BusinessName=@name');
            const residue=await pool.request().input('phone',sql.NVarChar(32),a.normalized).input('code',sql.NVarChar(64),a.tenantCode).query('SELECT (SELECT COUNT(*) FROM dbo.Tenant WHERE Code=@code)+(SELECT COUNT(*) FROM dbo.PublicSignupRegistration WHERE PhoneNormalized=@phone) AS n');
            assert.equal(Number(residue.recordset[0].n),0,'Synthetic tenant/registration cleanup');
          }
          console.log('PASS authenticated staging smoke cleanup');
        }
      }finally{await pool.close();}
    }
  }
}
void main().then(()=>process.exit(0),err=>{console.error('Employee recovery staging QA FAIL:',err instanceof Error?err.message:String(err));process.exit(1)});
