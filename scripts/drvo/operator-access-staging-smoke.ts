import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import sql from 'mssql';
import { purgeSmokeTenant } from './smokeTenantPurge';

const base = 'http://127.0.0.1:5500';
const tag = 'QA-OPERATOR-' + crypto.randomBytes(6).toString('hex').toUpperCase();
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
    const prefix='/api/admin/platform/tenants';
    async function call(path:string,method='GET',cookie?:string,data?:unknown){
      return fetch(base+path,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)}),redirect:'manual',signal:AbortSignal.timeout(90000)});
    }
    const registered:Array<{tenantId:string;cookie:string;initial:unknown}>=[];
    for(const a of accounts){
      a.attempted=true;
      const response=await call('/api/public/signup/complete','POST',undefined,{industry:'salon',needs:[],contactName:a.businessName,businessName:a.businessName,phone:a.phone,email:null,password,startMode:'real'});
      assert.equal(response.status,201);
      const data=await response.json();
      assert.equal(data.tenantCode,a.tenantCode);
      assert.equal(data.ownerLoginName,a.login);
      const login=await call('/api/auth/login','POST',undefined,{loginName:a.login,password});
      assert.equal(login.status,200);
      const rawCookie=login.headers.getSetCookie().find(x=>x.startsWith('pos_session='));
      assert.ok(rawCookie);
      const cookie=rawCookie.split(';')[0];
      const row=await pool.request().input('code',sql.NVarChar(64),a.tenantCode).query('SELECT TenantId FROM dbo.Tenant WHERE Code=@code');
      assert.equal(row.recordset.length,1);
      const tenantId=String(row.recordset[0].TenantId);
      const billing=await call('/api/tenant/billing','GET',cookie);
      assert.equal(billing.status,200);
      registered.push({tenantId,cookie,initial:await billing.json()});
    }
    assert.notEqual(registered[0].tenantId,registered[1].tenantId);
    for(const target of registered){
      for(const path of [prefix,prefix+'/'+target.tenantId,prefix+'/'+target.tenantId+'/readiness',prefix+'/'+target.tenantId+'/subscription']){
        const anon=await call(path);assert.equal(anon.status,401,'Anonymous operator endpoint denied');
        for(const actor of registered){
          const denied=await call(path,'GET',actor.cookie);
          assert.equal(denied.status,403,'Ordinary tenant owner denied operator read');
          const deniedBody=await denied.json();
          assert.equal(deniedBody.tenants,undefined);
          assert.equal(deniedBody.tenant,undefined);
          assert.equal(deniedBody.members,undefined);
          assert.equal(deniedBody.subscription,undefined);
        }
      }
      // Only target exact newly created synthetic tenants. If the gate ever
      // regresses, these operations cannot affect a real tenant.
      for(const actor of registered){
        const denied=await call(prefix+'/'+target.tenantId+'/subscription','PATCH',actor.cookie,{action:'suspend',expectedRevision:1});
        assert.equal(denied.status,403,'Ordinary tenant owner denied operator subscription write');
        const app=await call(prefix+'/'+target.tenantId+'/apps/install','POST',actor.cookie,{appCode:'booking'});
        assert.equal(app.status,403,'Ordinary tenant owner denied operator app install');
      }
      const after=await call('/api/tenant/billing','GET',target.cookie);
      assert.equal(after.status,200);
      // The integrated billing API includes a per-request evaluation timestamp.
      // Compare every other field, including access, revision, installed apps
      // and requests; never ignore a commercial state change.
      const { evaluatedAt: beforeAt, ...beforeState } = target.initial as Record<string, unknown>;
      const { evaluatedAt: afterAt, ...afterState } = await after.json() as Record<string, unknown>;
      if (beforeAt !== undefined || afterAt !== undefined) {
        assert.equal(typeof beforeAt, 'string', 'Initial billing evaluation timestamp');
        assert.equal(typeof afterAt, 'string', 'Final billing evaluation timestamp');
        const beforeTime = Date.parse(beforeAt as string);
        const afterTime = Date.parse(afterAt as string);
        assert.ok(Number.isFinite(beforeTime) && Number.isFinite(afterTime) && afterTime >= beforeTime,
          'Billing evaluation timestamps must be valid and chronological');
      }
      assert.deepEqual(afterState,beforeState,'Tenant billing unchanged after denied requests (excluding evaluation timestamp)');
    }
    console.log('PASS actual operator directory/detail/readiness/subscription anonymous and tenant-owner denial');
    console.log('PASS actual own/other synthetic tenant operator mutation denial and unchanged billing');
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
void main().then(()=>process.exit(0),err=>{console.error('Operator staging QA FAIL:',err instanceof Error?err.message:String(err));process.exit(1)});
