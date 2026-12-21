/** Real POS page browser smoke. All API requests are intercepted.
 * Financial route and SQL verification are separate; no real invoice writes. */
const assert=require('node:assert/strict');
module.exports=async function cashierPageAcceptance(browser,expect,origin){
 if(process.env.CI!=='true'||origin!=='http://localhost:5500'||process.env.DB_SERVER||process.env.CLOUD_DB_SERVER||process.env.LOCAL_DB_SERVER)
  throw Error('UNSAFE_CASHIER_PAGE_TEST');
 const context=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block'});
 const branch={branchId:1,branchCode:'FIXTURE',branchName:'Fixture branch',shortName:'Fixture',timeZone:'Africa/Cairo',businessDayCutoffTime:'05:00',canOperate:true,canViewReports:true,canSwitch:true,isCurrent:true};
 const date=new Date().toISOString().slice(0,10);
 const day={id:12,branchId:1,businessDate:date,status:true};
 const shift={id:13,branchId:1,businessDayId:12,newDay:date,userId:7,shiftId:1,startTime:'09:00',status:true,userName:'Fixture staff',shiftName:'Fixture shift'};
 const bootstrap={user:{userId:7,userName:'Fixture staff',userLevel:'admin',defaultShiftId:1},permissions:[],
  access:{roles:['admin'],isSuperAdmin:true,isPartnerOnly:false,defaultLandingPath:'/income/pos',allowedPagePaths:['/income/pos'],allowedPageKeys:[]},
  branches:[branch],activeBranch:branch,view:{branch,businessDay:day},operational:{branch,businessDay:day,shift,shiftOnOtherBranch:null},
  activeBranchState:{businessDay:day,openShiftCount:1},stale:false,needsRollover:false,expectedBusinessDate:date,reconciliationError:null,reconciliationAction:null,revision:'1:1:12:1:13:1:0',dbRoundTrips:0};
 const customer={ClientID:7,Name:'Fixture Referral Client',Mobile:'01000000007',BirthDate:'2000-01-01',Address:'Fixture',RegisterDate:'2026-01-01',Notes:null,CameFrom:'existing_loyal',CameFromDetails:null,ReferralCode:null};
 const posts=[],errors=[];
 try{
  await context.addCookies([{name:'pos_session',value:'fixture.invalid',url:origin,httpOnly:true,sameSite:'Lax'}]);
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(url.origin!==origin)return route.abort();
   if(!p.startsWith('/api/'))return route.continue();
   const json=(data,status=200)=>route.fulfill({status,json:data});
   if(p==='/api/operations/bootstrap')return json(bootstrap);
   if(p==='/api/tenant/context')return json({},503);
   if(p==='/api/customers')return json([customer]);
   if(p==='/api/barbers')return json(url.searchParams.get('scope')==='other'?[]:[{EmpID:7,EmpName:'Fixture Barber',Job:'barber',ImageUrl:null}]);
   if(p==='/api/services')return json([{ProID:39,ProName:'Fixture Service',ProNameAr:'Fixture Service',SPrice1:200,Bonus:0,CatID:1,CatName:'Hair',SalesCount:9,ImageUrl:null}]);
   if(p==='/api/payment-methods')return json([{ID:1,Name:'كاش'}]);
   if(p==='/api/inventory/branch')return json({items:[]});
   if(p==='/api/pos/team-attendance')return json({team:[]});
   if(p==='/api/pos/cut-club/staging-mode')return json({ok:false},503);
   if(p==='/api/pos/referrals/wallet'){
    assert.equal(url.searchParams.get('mode'),'unified');assert.equal(url.searchParams.get('clientId'),'7');
    return json({ok:true,previewOnly:true,disposableCheckout:true,financiallyEnabled:false,clientId:7,coins:750,
     promoCreditMinor:5000,creditEarnedMinor:5000,creditSpentMinor:0,creditCheckoutAvailable:true,
     vouchers:[{voucherId:11,discountBps:3000,source:'PROGRAM',redemptionEnabled:true}]});
   }
   if(p==='/api/sales'&&req.method()==='POST'){
    posts.push(req.postDataJSON());
    return json({error:'Fixture checkout denied',code:'FIXTURE_DENIED'},409);
   }
   return json({error:'Fixture endpoint unavailable'},503);
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  const opts={timeout:60000};
  const res=await page.goto(origin+'/income/pos',{waitUntil:'domcontentloaded',timeout:90000});
  assert.equal(res.status(),200);
  const search=page.getByPlaceholder('بحث بالاسم أو الموبايل...').filter({visible:true});
  await expect(search).toBeVisible(opts);await search.fill('Fixture Referral Client');
  await page.getByText('Fixture Referral Client',{exact:true}).filter({visible:true}).first().click({timeout:60000});
  await page.getByRole('button',{name:/Fixture Barber/}).filter({visible:true}).first().click({timeout:60000});
  const add=page.getByRole('button',{name:'إضافة',exact:true}).filter({visible:true}).first();
  await expect(add).toBeEnabled(opts);await add.click();
  const controls=page.getByRole('button',{name:'إحالات ومكافآت CUT CLUB'}).filter({visible:true});
  await expect(controls).toBeVisible(opts);await controls.click();
  const wallet=page.getByTestId('unified-rewards').filter({visible:true});await expect(wallet).toContainText('750 CC',opts);
  await wallet.getByRole('textbox',{name:'قيمة رصيد الإحالات'}).fill('30');
  await wallet.getByRole('button',{name:'استخدام الرصيد'}).click();
  const active=page.getByLabel('خصم الإحالة المطبق').filter({visible:true});await expect(active).toContainText('30 ج.م',opts);
  const save=page.getByRole('button',{name:'حفظ (F9)',exact:true}).filter({visible:true});
  await expect(save).toBeEnabled(opts);
  await save.click();
  await expect.poll(()=>posts.length,opts).toBe(1);
  const first=posts[0];
  assert.equal(first.clientId,7);assert.equal(first.subTotal,200);assert.equal(first.grandTotal,170);
  assert.equal(first.dis,0);assert.equal(first.disVal,0);
  assert.deepEqual(first.dynamicReferralQuote,{kind:'CREDIT_REDEMPTION',amountMinor:3000});
  assert.deepEqual(first.paymentAllocations,[{paymentMethodId:1,amount:170}]);
  assert.equal(first.payCash,170);assert.equal(first.items.length,1);assert.equal(first.items[0].proId,39);
  assert.match(first.requestId,/^[0-9a-f-]{36}$/i);
  assert.equal('referralCode' in first,false);assert.equal('referralVoucherId' in first,false);
  await expect(page.getByText('Fixture checkout denied',{exact:true}).filter({visible:true})).toBeVisible(opts);
  await expect(save).toBeEnabled(opts);await save.click();
  await expect.poll(()=>posts.length,opts).toBe(2);assert.deepEqual(posts[1],first);
  await expect(save).toBeEnabled(opts);
  await add.click();await expect(active).toContainText('الفاتورة اتغيرت',opts);
  await save.click();
  await expect(page.getByText('اتغيرت الفاتورة. ألغِ خصم الإحالة وأعد فحصه قبل الحفظ.',{exact:true}).filter({visible:true})).toBeVisible(opts);
  assert.equal(posts.length,2,'stale cart must not POST');
  assert.deepEqual(errors,[]);
  console.log('CASHIER_FULL_PAGE_BROWSER PASS: actual POS page, credit draft, exact payment payload, same request retry, stale cart blocked; intercepted API');
 }finally{await context.close();}
};
