const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const origin='http://127.0.0.1:5500',password='fixture-current-password',code='123456';
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    for(const width of [390,1440])for(const theme of ['light','dark']){
      const context=await browser.newContext({viewport:{width,height:900},locale:'ar-EG',colorScheme:theme,serviceWorkers:'block'});
      try{
        await context.addCookies([{name:'theme-mode',value:theme,url:origin},{name:'theme-palette',value:'drvo',url:origin}]);
        await context.addInitScript(theme=>localStorage.setItem('drvo-theme-v2',JSON.stringify({mode:theme,palette:'drvo'})),theme);
        const page=await context.newPage(),starts=[],verifies=[],messages=[];
        let unexpected=0,release;
        const pending=new Promise(resolve=>{release=resolve});
        page.on('console',msg=>messages.push(msg.text()));
        await page.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url());
          if(url.origin!==origin)return route.abort();
          const json=(status,body)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
          if(url.pathname==='/api/auth/owner-enrollment/start'&&req.method()==='POST'){
            starts.push(req.postDataJSON());
            if(starts.length===1)return json(403,{error:'PRIVATE_FIXTURE_ERROR'});
            if(starts.length===2)return route.abort('failed');
            if(starts.length===3)await pending;
            return json(200,{ok:true,expiresAtMs:await page.evaluate(()=>Date.now()+120000)});
          }
          if(url.pathname==='/api/auth/owner-enrollment/verify'&&req.method()==='POST'){
            verifies.push(req.postDataJSON());
            if(verifies.length===1)return json(400,{error:'PRIVATE_FIXTURE_ERROR'});
            if(verifies.length===2)return json(429,{error:'RETRY_LATER'});
            if(verifies.length===3)return route.abort('failed');
            if(verifies.length===5)return json(401,{error:'SESSION_REQUIRED'});
            return json(200,{ok:true,verified:true});
          }
          if(!['GET','HEAD','OPTIONS'].includes(req.method())){unexpected++;return route.abort();}
          if(url.pathname.startsWith('/api/'))return json(401,{});
          return route.continue();
        });
        const navigate=()=>page.goto(origin+'/start?view=enroll',{waitUntil:'load'});
        await navigate();
        const phone=page.getByLabel('رقم الموبايل',{exact:true}),pass=page.getByLabel('كلمة المرور الحالية',{exact:true});
        const send=page.getByRole('button',{name:'إرسال رمز التحقق',exact:true}),otp=page.getByLabel('رمز التحقق',{exact:true});
        const verify=page.getByRole('button',{name:'توثيق الرقم',exact:true});
        await phone.waitFor();await page.waitForFunction(theme=>document.documentElement.dataset.themeMode===theme,theme);
        await page.evaluate(()=>document.fonts.ready);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.screenshot({path:'owner-recovery-evidence/enrollment-'+theme+'-'+width+'-start.png'});
        await phone.fill('123');await pass.fill(password);await send.click();
        await page.getByRole('alert').filter({hasText:'رقم الموبايل المصري الصحيح'}).waitFor();
        assert.equal(starts.length,0);
        await phone.fill('01012345678');await send.click();
        await page.getByRole('alert').filter({hasText:'تعذر توثيق الرقم'}).waitFor();
        assert.equal(await pass.inputValue(),'');assert.equal(await page.getByText('PRIVATE_FIXTURE_ERROR').count(),0);
        await pass.fill(password);await send.click();
        await page.getByRole('alert').filter({hasText:'تعذر تأكيد إرسال الرمز'}).waitFor();
        assert.equal(await pass.inputValue(),'');
        await pass.fill(password);await send.click();
        const busy=page.getByRole('button',{name:'جاري الطلب...'});await busy.waitFor();assert.equal(await busy.isDisabled(),true);
        assert.equal(await phone.isDisabled(),true);release();
        await page.getByRole('heading',{name:'أكد رقم الموبايل'}).waitFor();
        assert.equal(await pass.count(),0);
        for(const body of starts)assert.deepEqual(body,{phone:'201012345678',password});
        await page.screenshot({path:'owner-recovery-evidence/enrollment-'+theme+'-'+width+'-confirm.png'});
        await otp.fill(code);await verify.click();await page.getByRole('alert').filter({hasText:'الرمز غير صحيح'}).waitFor();assert.equal(await otp.inputValue(),'');
        await otp.fill(code);await verify.click();await page.getByRole('alert').filter({hasText:'محاولات كثيرة'}).waitFor();
        await otp.fill(code);await verify.click();await page.getByRole('alert').filter({hasText:'تعذر تأكيد نتيجة التوثيق'}).waitFor();
        await otp.fill(code);await verify.click();await page.getByRole('heading',{name:'تم توثيق رقم الموبايل'}).waitFor();
        assert.equal(await otp.count(),0);
        for(const body of verifies)assert.deepEqual(body,{code});
        await page.screenshot({path:'owner-recovery-evidence/enrollment-'+theme+'-'+width+'-success.png'});
        const persisted=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage},cookie:document.cookie,url:location.href}));
        for(const secret of [password,code,'201012345678'])assert.ok(!persisted.includes(secret));
        assert.ok(!messages.some(line=>line.includes(password)||line.includes('PRIVATE_FIXTURE_ERROR')));
        // Session invalidation and server-issued expiry, separate journeys.
        await navigate();await phone.fill('01012345678');await pass.fill(password);await send.click();
        await page.getByRole('heading',{name:'أكد رقم الموبايل'}).waitFor();
        await otp.fill(code);await verify.click();await page.getByRole('heading',{name:'انتهت الجلسة'}).waitFor();
        assert.equal(await page.getByRole('link',{name:'تسجيل الدخول',exact:true}).getAttribute('href'),'/login');
        await page.clock.install();await navigate();await phone.fill('01012345678');await pass.fill(password);await send.click();
        await page.getByRole('heading',{name:'أكد رقم الموبايل'}).waitFor();
        await page.clock.fastForward(121000);
        await page.getByText('انتهت المهلة. ابدأ طلبًا جديدًا.',{exact:true}).waitFor();
        assert.equal(await verify.isDisabled(),true);
        await page.getByRole('button',{name:'بدء طلب جديد بعد انتهاء المهلة'}).click();
        await pass.waitFor();assert.equal(await pass.inputValue(),'');
        assert.equal(verifies.length,5);assert.equal(unexpected,0);
        console.log('PASS owner enrollment browser '+theme+' '+width+': validation, transient password, OTP-only confirmation, throttling, uncertain delivery, session expiry and deadline');
      }finally{await context.close();}
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error instanceof Error?error.message:'ENROLLMENT_BROWSER_QA_FAILED');process.exitCode=1;});
