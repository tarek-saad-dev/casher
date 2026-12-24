/** QA only: real Chromium -> website BFF -> Casher Next.js -> disposable SQL.
 * Never use a production host, database, session, or secret. */
const assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
const {resolve}=require('node:path');
const sql=require('mssql');
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const pin='f8d3a17430c475e4a9211f5013cf696371f29409';
const website=resolve(process.argv[2]||'');
const root=process.cwd();
const password=process.env.CUT_CLUB_REWARD_EPHEMERAL_AGENT_PASSWORD;
const key='disposable-browser-reward-transport-test-only';
const backend='http://localhost:5500',origin='http://localhost:3113';
if(process.env.CI!=='true'||process.env.CUT_CLUB_REWARD_EPHEMERAL_SQL!=='1'||
   process.env.CUT_CLUB_REWARD_EPHEMERAL_HOST!=='127.0.0.1'||!password||
   process.env.DB_SERVER||process.env.CLOUD_DB_SERVER||process.env.LOCAL_DB_SERVER||
   website===root||execFileSync('git',['rev-parse','HEAD'],{cwd:website,encoding:'utf8'}).trim()!==pin)
  throw Error('REFUSE_UNSAFE_BROWSER_SQL_ENV');
const {chromium}=createRequire(resolve(website,'package.json'))('@playwright/test');
const children=[];
function start(cwd,port,env){
  const p=spawn(process.execPath,[resolve(cwd,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port',String(port)],{
    cwd,detached:true,stdio:'inherit',env:{...process.env,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',
      NODE_OPTIONS:'--dns-result-order=ipv4first',...env},
  });
  children.push(p);
  return p;
}
async function warm(url,status,headers={},expectedHtmlMarker){
  const deadline=Date.now()+120000;
  while(Date.now()<deadline){
    try{
      const r=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(45000)});
      if(r.status===status){
        if(expectedHtmlMarker){const html=await r.text();if(!html.includes(expectedHtmlMarker))throw Error('LOCAL_HTML_NOT_READY');}
        else await r.arrayBuffer();
        return;
      }
      await r.arrayBuffer();
    }catch{}
    await new Promise(r=>setTimeout(r,1000));
  }
  throw Error('LOCAL_HTTP_NOT_READY '+new URL(url).pathname);
}
async function main(){
  let db,browser;
  try{
    db=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,
      options:{encrypt:false,trustServerCertificate:true},pool:{min:0,max:2}}).connect();
    const guard=(await db.request().query('SELECT DB_NAME() Db,SUSER_SNAME() LoginName')).recordset[0];
    assert.deepEqual(guard,{Db:'last132_agent',LoginName:'drvo_agent'});
    // Only the disposable service container; the earlier SQL lifecycle suite
    // has finished and closed its pool. Reset its synthetic fixtures in FK order.
    await db.request().query(`
      DELETE dbo.TblInventoryUsageLog; DELETE dbo.CutClubVoucherInvoiceClaim;
      DELETE dbo.TblinvServDetail; DELETE dbo.TblinvServHead;
      DELETE dbo.CutClubRewardIntent; DELETE dbo.CutClubRewardCommand;
      DELETE dbo.TblClientInventory; DELETE dbo.TblLoyaltyPointLedger;
      UPDATE dbo.TblClientLoyalty SET PointsBalance=500 WHERE ClientID=7;
      UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=1,ServiceID=39,PriceCoins=200 WHERE ItemID=15;
      UPDATE dbo.TblPro SET ProType=N'serv' WHERE ProID=39;
      UPDATE dbo.TblClient SET Mobile='01000000000' WHERE ClientID=7;
      UPDATE dbo.CutClubMemberAccount SET AccessStatus='ENABLED',LinkStatus='ACTIVE',LegacyClientID=7;
      UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=NULL,ExpiresAtUtc=DATEADD(MINUTE,30,SYSUTCDATETIME());
    `);
    start(root,5500,{
      HAWAI_DB_CLASS:'isolated',LOCAL_DB_SERVER:'127.0.0.1',LOCAL_DB_PORT:'1433',LOCAL_DB_NAME:'last132_agent',
      LOCAL_DB_USER:'drvo_agent',LOCAL_DB_PASSWORD:password,LOCAL_DB_ENCRYPT:'false',LOCAL_DB_TRUST_CERT:'true',
      CUT_CLUB_MEMBER_WALLET_ENABLED:'true',CUT_CLUB_AUTH_TENANT_ID:tenant,CUT_CLUB_AUTH_TENANT_CODE:'CASHER_BOOT',
      CUT_CLUB_BFF_SHARED_KEY:key,CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED:'true',CUT_CLUB_STAGING_REWARD_INTENT_ENABLED:'true',
      CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED:'true',POS_SALE_IDEMPOTENCY_ENABLED:'true',
      NEXT_PUBLIC_POS_SALE_IDEMPOTENCY_ENABLED:'true',NEXT_PUBLIC_POS_REFERRAL_CHECKOUT_ENABLED:'true',
      NEXT_PUBLIC_POS_REFERRAL_WALLET_ENABLED:'true',NEXT_PUBLIC_REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT:'true',
      CUT_CLUB_STAGING_REWARD_BRANCH_ID:'1',CUT_CLUB_STAGING_REWARD_APPROVED_BRANCHES_JSON:JSON.stringify([tenant+':1']),
      CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON:JSON.stringify([tenant+':1']),
    });
    // Compile the real handlers before the website's 15 second upstream deadline.
    const api=backend+'/api/public/cut-club/rewards';
    for(const suffix of ['', '/intent','/voucher','/purchases'])await warm(api+suffix,401);
    await warm(api+'/purchase',403);
    start(website,3113,{
      CUT_CLUB_WEBSITE_AUTH_ENABLED:'true',CUT_CLUB_WEBSITE_STAGING_PURCHASE_ENABLED:'true',
      CUT_CLUB_WEBSITE_STAGING_INTENT_ENABLED:'true',CUT_CLUB_CASHER_ORIGIN:backend,CUT_CLUB_BFF_SHARED_KEY:key,
      CUT_CLUB_PUBLIC_ORIGIN:origin,NEXT_PUBLIC_BOOKING_API_BASE_URL:backend,
      DECEMBER_EXAM_PUBLIC_LAUNCH_ENABLED:'false',DECEMBER_EXAM_INTERNAL_REGISTRATION_ENABLED:'false',
    });
    await warm(origin+'/api/club/rewards',401);
    browser=await chromium.launch({headless:true});
    let context=await browser.newContext({serviceWorkers:'block'});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    let page=await context.newPage();
    assert.equal((await page.goto(origin+'/api/club/rewards')).status(),401);
    await context.addCookies([{name:'cutclub_session',value:'A'.repeat(43),url:origin,httpOnly:true,sameSite:'Lax'}]);
    const call=async(path,status,body,headers={})=>{
      const result=await page.evaluate(async({path,body,headers})=>{
        const r=await fetch('/api/club/rewards'+path,{method:body===undefined?'GET':'POST',
          headers:{...headers,...(body===undefined?{}:{'content-type':'application/json'})},
          ...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store'});
        return {status:r.status,cache:r.headers.get('cache-control'),data:await r.json()};
      },{path,body,headers});
      assert.equal(result.status,status,'BFF '+path+' '+JSON.stringify({code:result.data?.code}));
      assert.match(result.cache,/no-store/);
      return result.data;
    };
    const catalog=await call('',200);
    assert.equal(catalog.balance,500);assert.equal(catalog.purchaseEnabled,true);
    assert.equal(catalog.items.find(i=>i.id===15)?.purchaseAvailable,true);
    const prepared=await call('/intent',200,{action:'prepare',itemId:15,expectedCoins:200});
    assert.equal(prepared.intent.status,'PENDING');
    const body={itemId:15,expectedCoins:200,idempotencyKey:prepared.intent.requestKey};
    const first=await call('/purchase',200,body);
    assert.equal(first.replayed,false);assert.equal(first.receipt.balanceAfter,300);
    assert.deepEqual(await call('/purchase',200,body),{...first,replayed:true});
    const recovered=await call('/purchases',200,undefined,{'x-cut-club-request-key':body.idempotencyKey});
    assert.equal(recovered.status,'COMMITTED');assert.equal(recovered.receipt.inventoryId,first.receipt.inventoryId);
    assert.equal('voucherCode' in recovered.receipt,false);
    const voucherHeader={'x-cut-club-inventory-id':String(first.receipt.inventoryId)};
    assert.deepEqual((await call('/voucher',200,undefined,voucherHeader)).voucher,
      {inventoryId:first.receipt.inventoryId,voucherCode:first.receipt.voucherCode});
    await call('/intent',200,{action:'acknowledge',requestKey:body.idempotencyKey});
    await call('/purchase',409,body);
    await db.request().query('UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=SYSUTCDATETIME()');
    await call('/voucher',401,undefined,voucherHeader);
    const state=(await db.request().query(`
      SELECT (SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=7) Coins,
       (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=15) Stock,
       (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger) LedgerRows,
       (SELECT COUNT(*) FROM dbo.CutClubRewardCommand) Commands,
       (SELECT COUNT(*) FROM dbo.TblClientInventory) Vouchers
    `)).recordset[0];
    assert.deepEqual(state,{Coins:300,Stock:0,LedgerRows:1,Commands:1,Vouchers:1});
    console.log('CROSS_REPO_BROWSER_REWARD_TRANSPORT PASS: real HTTP, BFF, SQL; one debit and voucher, revoked session denied');
    // A fresh fixture lifecycle now uses the actual customer-facing components,
    // not page.evaluate API calls. The first scenario is already asserted.
    await db.request().query(`
      SET XACT_ABORT ON;
      BEGIN TRAN;
      DELETE dbo.CutClubRewardIntent; DELETE dbo.CutClubRewardCommand;
      DELETE dbo.TblClientInventory; DELETE dbo.TblLoyaltyPointLedger;
      UPDATE dbo.TblClientLoyalty SET PointsBalance=500 WHERE ClientID=7;
      UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=1 WHERE ItemID=15;
      UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=NULL,ExpiresAtUtc=DATEADD(MINUTE,30,SYSUTCDATETIME());
      COMMIT;
    `);
    await warm(backend+'/api/public/cut-club/wallet',401);
    // The earlier scenario deliberately revokes its session. Start the actual
    // UI scenario with a fresh browser context and prove the reset through BFF
    // before navigation. No API interception or synthetic purchase response.
    await context.close();
    context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await context.addCookies([{name:'cutclub_session',value:'A'.repeat(43),url:origin,httpOnly:true,sameSite:'Lax'}]);
    page=await context.newPage();
    const resetResponse=await page.goto(origin+'/api/club/rewards');
    assert.equal(resetResponse?.status(),200,'fresh UI session catalog');
    const resetCatalog=await resetResponse.json();
    assert.equal(resetCatalog.balance,500);
    assert.equal(resetCatalog.purchaseEnabled,true);
    assert.equal(resetCatalog.items.find(i=>i.id===15)?.purchaseAvailable,true);
    // Warm the actual authenticated server-rendered route on the isolated dev
    // server before the cold browser navigation. This compiles the route without
    // altering its database, browser context, or client-side purchase assertions.
    await warm(origin+'/club/rewards',200,{'cookie':'cutclub_session='+ 'A'.repeat(43)},'كتالوج المكافآت');
    let pageErrorCount=0,rewardApiStatus=null,localScriptResponses=0;
    const localAssetFailures=[];
    const localScriptPath=req=>{
      const parsed=new URL(req.url());
      return parsed.origin===origin&&req.resourceType()==='script'&&parsed.pathname.startsWith('/_next/')?parsed.pathname:null;
    };
    page.on('pageerror',()=>pageErrorCount++);
    page.on('requestfailed',req=>{const p=localScriptPath(req);if(p&&localAssetFailures.length<20)localAssetFailures.push({path:p,error:req.failure()?.errorText??'unknown'});});
    page.on('response',r=>{
      if(new URL(r.url()).pathname==='/api/club/rewards')rewardApiStatus=r.status();
      const p=localScriptPath(r.request());
      if(p){localScriptResponses++;if(!r.ok()&&localAssetFailures.length<20)localAssetFailures.push({path:p,status:r.status()});}
    });
    const {expect}=createRequire(resolve(website,'package.json'))('@playwright/test');
    const opts={timeout:60000};
    const response=await page.goto(origin+'/club/rewards',{waitUntil:'domcontentloaded',timeout:90000});
    assert.equal(response.status(),200);
    const buy=page.getByRole('button',{name:'شراء ماسك وجه',exact:true});
    try{await expect(buy).toBeEnabled(opts);}catch(error){
      console.error('CROSS_REPO_UI_DIAGNOSTIC',JSON.stringify({pageErrorCount,rewardApiStatus,
        readyState:await page.evaluate(()=>document.readyState),
        localScriptResponses,localAssetFailures,
        marketplace:await page.getByRole('region',{name:'كتالوج المكافآت'}).count(),
        loading:await page.getByText('جاري تحميل المكافآت من CUT Salon…',{exact:true}).count(),
        rewardHeading:await page.getByRole('button',{name:/شراء ماسك وجه/}).count(),
        accountStatus:await page.getByTestId('cut-club-account-status').count()}));
      throw error;
    }
    await buy.click();
    await page.getByRole('button',{name:'حفظ طلب الشراء',exact:true}).click();
    const spend=page.getByRole('button',{name:'تنفيذ الشراء',exact:true});
    await expect(spend).toBeEnabled(opts);
    await spend.click();
    const receipt=page.getByRole('region',{name:'إيصال شراء المكافأة'});
    await expect(receipt).toBeVisible(opts);
    await expect(receipt).toContainText('٣٠٠',opts);
    await expect(receipt.getByText(/^CUT-[A-F0-9]{40}$/)).toHaveCount(0);
    await receipt.getByRole('button',{name:'إظهار كود القسيمة'}).click();
    await expect(receipt.getByText(/^CUT-[A-F0-9]{40}$/)).toBeVisible(opts);
    await receipt.getByRole('button',{name:'استلمت الكود — إغلاق الطلب'}).click();
    await expect(receipt).toHaveCount(0,opts);
    await expect(page.getByRole('button',{name:'شراء ماسك وجه غير متاح حاليًا'})).toBeDisabled(opts);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await page.setViewportSize({width:1280,height:900});
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(page.getByRole('button',{name:'شراء ماسك وجه غير متاح حاليًا'})).toBeDisabled(opts);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    const uiState=(await db.request().query(`
      SELECT (SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=7) Coins,
        (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=15) Stock,
        (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger) LedgerRows,
        (SELECT COUNT(*) FROM dbo.CutClubRewardCommand) Commands,
        (SELECT COUNT(*) FROM dbo.TblClientInventory) Vouchers,
        (SELECT COUNT(*) FROM dbo.CutClubRewardIntent) OpenIntents
    `)).recordset[0];
    assert.deepEqual(uiState,{Coins:300,Stock:0,LedgerRows:1,Commands:1,Vouchers:1,OpenIntents:0});
    console.log('CROSS_REPO_CUSTOMER_UI PASS: actual mobile checkout and voucher reveal; desktop reload; one SQL debit');
    await require('./browser-cashier-page.cjs')(browser,expect,backend);

  }finally{
    await browser?.close().catch(()=>{});
    for(const p of children.reverse()){try{process.kill(-p.pid,'SIGTERM');}catch{}}
    await db?.close().catch(()=>{});
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
