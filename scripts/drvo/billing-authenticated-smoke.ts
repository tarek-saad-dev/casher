import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import sql from 'mssql';
import { purgeSmokeTenant } from './smokeTenantPurge';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.RUNNER_TEMP + '/onboarding-browser/node_modules/playwright');
const base = 'http://127.0.0.1:5500';
const tag = 'QA-BILL-' + crypto.randomBytes(6).toString('hex').toUpperCase();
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
  let browser:any;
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
    const schema=await pool.request().query(`SELECT COUNT(*) n FROM dbo.ModularPriceCatalog WHERE CatalogCode=N'salon-selection-draft' AND IndustryCode=N'salon' AND Version=1 AND Status=N'draft';`);
    assert.equal(Number(schema.recordset[0].n),1,'Staging draft catalog must already exist; no migrations applied by this smoke');
    browser=await chromium.launch({headless:true});
    fs.mkdirSync('authenticated-evidence',{recursive:true});
    const contexts:any[]=[];
    const billing='/api/tenant/billing',draftPath='/api/tenant/modular-draft',inquiry='/api/tenant/modular-quote-inquiries';
    async function read(context:any,path:string){
      const res=await context.request.get(base+path,{timeout:120000});
      assert.equal(res.status(),200,'GET '+path);return res.json();
    }
    async function write(context:any,path:string,method:string,data:any,status=200){
      const res=await context.request.fetch(base+path,{method,data,timeout:120000});
      assert.equal(res.status(),status,method+' '+path);return res.json();
    }
    const initial:any[]=[];
    for(const [i,a] of accounts.entries()){
      const context=await browser.newContext({viewport:{width:i===0?390:1440,height:900},locale:'ar-EG',serviceWorkers:'block'});
      contexts.push(context);
      await context.route('**/*',async (route:any)=>{
        const req=route.request();
        if(new URL(req.url()).origin!==base||!['GET','HEAD','OPTIONS'].includes(req.method()))return route.abort();
        return route.continue();
      });
      a.attempted=true;
      const result=await write(context,'/api/public/signup/complete','POST',{industry:'salon',needs:[],contactName:a.businessName,businessName:a.businessName,phone:a.phone,email:null,password,startMode:'real'},201);
      assert.equal(result.tenantCode,a.tenantCode);
      assert.equal(result.ownerLoginName,a.login);
      assert.ok((await context.cookies()).some((c:any)=>c.name==='pos_session'));
      const state=await read(context,billing);
      assert.equal(state.access.reason,'TRIAL_VALID');
      assert.equal(state.access.allowed,true);
      assert.equal(state.paymentMode,'no_checkout');
      assert.equal(state.newPaidRequestsEnabled,false);
      assert.equal(state.protectedTenant,false);
      assert.equal((await read(context,draftPath)).draft,null);
      assert.deepEqual((await read(context,inquiry)).requests,[]);
      initial.push(state);
    }
    const [ownerA,ownerB]=contexts;
    const options=(await read(ownerA,draftPath)).options;
    const apps=options.filter((x:any)=>x.group==='required'&&x.selectable).map((x:any)=>x.code);
    assert.ok(apps.length>0);
    const first=await write(ownerA,draftPath,'PUT',{apps,branches:1,billingCycle:'monthly',expectedRevision:null});
    assert.equal(first.draft.revision,1);
    assert.equal(first.paid,false);
    const second=await write(ownerA,draftPath,'PUT',{apps,branches:2,billingCycle:'annual',expectedRevision:1});
    assert.equal(second.draft.draftId,first.draft.draftId);
    assert.equal(second.draft.revision,2);
    assert.equal(second.draft.branches,2);
    assert.equal(second.draft.billingCycle,'annual');
    assert.equal(second.subscriptionChanged,false);
    assert.equal(second.installedAppsChanged,false);
    const duplicate=await write(ownerA,draftPath,'PUT',{apps,branches:2,billingCycle:'annual',expectedRevision:2});
    assert.equal(duplicate.draft.revision,2);
    const stale=await write(ownerA,draftPath,'PUT',{apps,branches:3,billingCycle:'annual',expectedRevision:1},409);
    assert.equal(stale.code,'REVISION_CONFLICT');
    assert.equal((await read(ownerA,draftPath)).draft.branches,2);
    const request=await write(ownerA,inquiry,'POST',{expectedDraftRevision:2});
    assert.equal(request.amountEgp,null);
    assert.equal(request.paid,false);
    assert.equal(request.canCheckout,false);
    assert.equal(request.orderCreated,false);
    const repeat=await write(ownerA,inquiry,'POST',{expectedDraftRevision:2});
    assert.equal(repeat.requestId,request.requestId);
    const old=await write(ownerA,billing,'POST',{},409);
    assert.equal(old.code,'LEGACY_PLAN_REQUESTS_CLOSED');
    assert.equal((await read(ownerB,draftPath)).draft,null);
    assert.deepEqual((await read(ownerB,inquiry)).requests,[]);
    console.log('PASS actual draft create/update/no-op/conflict, inquiry idempotency and independent tenant state');
    for(const [i,context] of contexts.entries()){
      const after=await read(context,billing);
      assert.deepEqual(after.subscription,initial[i].subscription);
      assert.deepEqual([...after.installedApps].sort(),[...initial[i].installedApps].sort());
      const page=await context.newPage();
      page.setDefaultTimeout(90000);
      const nav=await page.goto(base+'/admin/billing',{waitUntil:'load',timeout:120000});
      assert.equal(nav?.status(),200);
      assert.equal(new URL(page.url()).pathname,'/admin/billing');
      await page.getByText('التجربة المجانية سارية',{exact:true}).waitFor();
      await page.getByText(i===0?'المسودة محفوظة · إصدار 2':'لسه مفيش مسودة محفوظة',{exact:true}).waitFor();
      if(i===0)await page.getByRole('button',{name:'تم تسجيل طلب لهذه المسودة'}).waitFor();
      await page.evaluate(()=>document.fonts.ready);
      assert.ok(await page.evaluate(()=>Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-document.documentElement.clientWidth)<=2);
      await page.screenshot({path:'authenticated-evidence/'+i+'-billing.png',fullPage:true});
    }
    const anonymous=await browser.newContext();
    for(const endpoint of [billing,draftPath,inquiry]){
      const res=await anonymous.request.get(base+endpoint);
      assert.equal(res.status(),401);
    }
    await anonymous.close();
    console.log('PASS authenticated billing UI, unchanged subscriptions and installed apps, anonymous denial');
  }finally{
    try{if(browser)await browser.close();}finally{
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
void main().then(()=>process.exit(0),err=>{console.error('Billing staging QA FAIL:',err instanceof Error?err.message:String(err));process.exit(1)});
