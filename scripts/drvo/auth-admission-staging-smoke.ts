import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import sql from 'mssql';
import { purgeSmokeTenant } from './smokeTenantPurge';

const base = 'http://127.0.0.1:5500';
const tag = 'QA-AUTH-' + crypto.randomBytes(6).toString('hex').toUpperCase();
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
    const login='/api/auth/login';
    async function post(path:string,data:unknown,headers:Record<string,string>={}){
      return fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data),redirect:'manual',signal:AbortSignal.timeout(90000)});
    }
    async function checkLogin(a:typeof accounts[number]){
      const response=await post(login,{loginName:a.login,password});
      assert.equal(response.status,200,'Valid synthetic account login');
      const data=await response.json();
      assert.ok(Number.isSafeInteger(data.UserID));
      const cookie=response.headers.getSetCookie().find(x=>x.startsWith('pos_session='));
      assert.ok(cookie,'Login must issue actual session cookie');
      assert.match(cookie,/HttpOnly/i);
      const sessionCookie=cookie.split(';')[0];
      const billing=await fetch(base+'/api/tenant/billing',{headers:{cookie:sessionCookie},redirect:'manual'});
      assert.equal(billing.status,200,'Actual authenticated billing read');
      assert.equal((await billing.json()).access.reason,'TRIAL_VALID');
      const journey=await fetch(base+'/api/tenant/onboarding',{headers:{cookie:sessionCookie},redirect:'manual'});
      assert.equal(journey.status,200);
      assert.equal((await journey.json()).journey.tenantName,a.businessName,'Session bound to correct synthetic tenant');
      return data.UserID;
    }
    for(const a of accounts){
      a.attempted=true;
      const response=await post('/api/public/signup/complete',{industry:'salon',needs:[],contactName:a.businessName,businessName:a.businessName,phone:a.phone,email:null,password,startMode:'real'});
      assert.equal(response.status,201);
      const data=await response.json();
      assert.equal(data.tenantCode,a.tenantCode);
      assert.equal(data.ownerLoginName,a.login);
    }
    for(const bad of [null,[],{loginName:123,password:'x'}]){
      const response=await post(login,bad);assert.equal(response.status,400);
      assert.equal(response.headers.get('set-cookie'),null);
    }
    assert.equal((await post(login,{loginName:accounts[0].login,password:'x'.repeat(17000)})).status,413);
    assert.equal((await post(login,{loginName:accounts[0].login,password},{'sec-fetch-site':'cross-site'})).status,403);
    console.log('PASS real login route rejects malformed, oversized and cross-site requests');
    const a=accounts[0];
    // Use an isolated nonexistent login, checked against the staging database,
    // so the burst cannot update password state or lock a real account.
    const fake='qa_auth_'+crypto.randomBytes(12).toString('hex');
    const found=await pool.request().input('name',sql.NVarChar(50),fake).query('SELECT COUNT(*) AS n FROM dbo.TblUser WHERE loginName=@name');
    assert.equal(Number(found.recordset[0].n),0);
    const burst=await Promise.all(Array.from({length:9},()=>post(login,{loginName:fake,password})));
    const statuses=burst.map(x=>x.status);
    assert.equal(statuses.filter(x=>x===401).length,8);
    assert.equal(statuses.filter(x=>x===429).length,1);
    const limited=burst.find(x=>x.status===429)!;
    const retry=Number(limited.headers.get('retry-after'));
    assert.ok(retry>=1&&retry<=60);
    assert.equal((await limited.json()).code,'LOGIN_RATE_LIMITED');
    assert.ok(burst.every(x=>!x.headers.get('set-cookie')));
    const idA=await checkLogin(a);
    const idB=await checkLogin(accounts[1]);
    assert.notEqual(idA,idB);
    console.log('PASS real 429 admission, Retry-After, independent valid logins and tenant-bound sessions');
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
void main().then(()=>process.exit(0),err=>{console.error('Auth staging QA FAIL:',err instanceof Error?err.message:String(err));process.exit(1)});
