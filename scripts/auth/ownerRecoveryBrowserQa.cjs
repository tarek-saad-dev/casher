const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const origin='http://127.0.0.1:5500';
const resetId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const password='fictional-password-only';
const code='123456';
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    for(const width of [390,1440])for(const theme of ['light','dark']){
      const context=await browser.newContext({viewport:{width,height:900},locale:'ar-EG',colorScheme:theme,serviceWorkers:'block'});
      try{
        await context.addCookies([{name:'theme-mode',value:theme,url:origin},{name:'theme-palette',value:'drvo',url:origin}]);
        await context.addInitScript(theme=>localStorage.setItem('drvo-theme-v2',JSON.stringify({mode:theme,palette:'drvo'})),theme);
        const page=await context.newPage();
        const starts=[],completions=[],messages=[];
        let unexpected=0,release;
        const delayed=new Promise(resolve=>{release=resolve});
        page.on('console',msg=>messages.push(msg.text()));
        await page.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url());
          if(url.origin!==origin)return route.abort();
          const json=(status,body)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
          if(url.pathname==='/api/public/owner-recovery/start'&&req.method()==='POST'){
            starts.push(req.postDataJSON());
            if(starts.length===1)return route.abort('failed');
            if(starts.length===2)await delayed;
            return json(202,{accepted:true,resetId});
          }
          if(url.pathname==='/api/public/owner-recovery/complete'&&req.method()==='POST'){
            completions.push(req.postDataJSON());
            if(completions.length===1)return json(400,{error:'FIXTURE_PRIVATE_BACKEND_TEXT'});
            if(completions.length===2)return route.abort('failed');
            return json(200,{ok:true});
          }
          if(!['GET','HEAD','OPTIONS'].includes(req.method())){unexpected++;return route.abort();}
          if(url.pathname.startsWith('/api/'))return json(401,{});
          return route.continue();
        });
        await page.goto(origin+'/start',{waitUntil:'load'});
        const login=page.getByLabel('اسم المستخدم',{exact:true}),phone=page.getByLabel('رقم الموبايل الموثق',{exact:true});
        await login.waitFor();
        await page.waitForFunction(theme=>document.documentElement.dataset.themeMode===theme,theme);
        await page.evaluate(()=>document.fonts.ready);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.screenshot({path:'owner-recovery-evidence/'+theme+'-'+width+'-start.png'});
        await login.fill('fixture-owner');await phone.fill('01012345678');
        await page.getByRole('button',{name:'متابعة',exact:true}).click();
        await page.getByRole('alert').filter({hasText:'تعذر الاتصال'}).waitFor();
        assert.equal(starts.length,1);
        assert.match(starts[0].requestId,/^[a-f0-9-]{36}$/);
        assert.equal(starts[0].phone,'201012345678');
        await page.getByRole('button',{name:'متابعة',exact:true}).click();
        const loading=page.getByRole('button',{name:'جاري الطلب...'});
        await loading.waitFor();assert.equal(await loading.isDisabled(),true);
        assert.equal(await login.isDisabled(),true);assert.equal(await phone.isDisabled(),true);
        await page.waitForFunction(()=>document.querySelector('button[aria-busy="true"]')!==null);
        release();
        await page.getByRole('heading',{name:'أكد طلب الاسترجاع'}).waitFor();
        assert.equal(starts.length,2);assert.deepEqual(starts[0],starts[1]);
        await page.getByText('لو البيانات صحيحة والحساب مؤهل، هيصلك رمز على واتساب. الرسالة دي مش تأكيد لوجود الحساب.',{exact:true}).waitFor();
        const otp=page.getByLabel('رمز التحقق',{exact:true}),pass=page.getByLabel('كلمة المرور الجديدة',{exact:true}),confirm=page.getByLabel('تأكيد كلمة المرور',{exact:true});
        await page.screenshot({path:'owner-recovery-evidence/'+theme+'-'+width+'-confirm.png'});
        const submit=page.getByRole('button',{name:'تغيير كلمة المرور',exact:true});
        async function fill(value=password){await otp.fill(code);await pass.fill(password);await confirm.fill(value);}
        await fill('not-the-same');await submit.click();
        await page.getByRole('alert').filter({hasText:'غير متطابقتين'}).waitFor();assert.equal(completions.length,0);
        const toggle=page.getByRole('button',{name:'إظهار كلمة المرور'});
        await toggle.click();assert.equal(await pass.getAttribute('type'),'text');await toggle.click();
        await fill();await submit.click();
        await page.getByRole('alert').filter({hasText:'تعذر تأكيد الطلب'}).waitFor();
        assert.equal(await otp.inputValue(),'');assert.equal(await pass.inputValue(),'');assert.equal(await confirm.inputValue(),'');
        assert.deepEqual(completions[0],{resetId,code,newPassword:password});
        assert.equal(await page.getByText('FIXTURE_PRIVATE_BACKEND_TEXT').count(),0);
        await fill();await submit.click();
        await page.getByRole('alert').filter({hasText:'تعذر تأكيد النتيجة'}).waitFor();
        assert.equal(await pass.inputValue(),'');
        await fill();await submit.click();
        await page.getByRole('heading',{name:'تم تغيير كلمة المرور'}).waitFor();
        assert.equal(await page.getByRole('link',{name:'تسجيل الدخول',exact:true}).getAttribute('href'),'/login');
        assert.equal(await pass.count(),0);assert.equal(await otp.count(),0);
        const persisted=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage},cookie:document.cookie,url:location.href}));
        for(const secret of [password,code,resetId,starts[0].requestId])assert.ok(!persisted.includes(secret));
        assert.ok(!messages.some(line=>line.includes(password)||line.includes('FIXTURE_PRIVATE_BACKEND_TEXT')));
        assert.equal(unexpected,0);
        await page.screenshot({path:'owner-recovery-evidence/'+theme+'-'+width+'-success.png'});
        // Local deadline is only UX guidance, not server authority.
        await page.clock.install();
        await page.reload({waitUntil:'load'});
        await login.fill('fixture-owner');await phone.fill('01012345678');
        await page.getByRole('button',{name:'متابعة',exact:true}).click();
        await page.getByRole('heading',{name:'أكد طلب الاسترجاع'}).waitFor();
        await page.clock.fastForward(301000);
        await page.getByText('انتهت المهلة. ابدأ طلبًا جديدًا.',{exact:true}).waitFor();
        assert.equal(await submit.isDisabled(),true);
        await page.getByRole('button',{name:'بدء طلب جديد بعد انتهاء المهلة'}).click();
        await page.getByRole('button',{name:'متابعة',exact:true}).click();
        await page.getByRole('heading',{name:'أكد طلب الاسترجاع'}).waitFor();
        assert.notEqual(starts[2].requestId,starts[3].requestId);
        assert.equal(completions.length,3);
        console.log('PASS owner recovery browser '+theme+' '+width+': nonce retry, validation, generic errors, uncertain completion, success, expiry and no storage');
      }finally{await context.close();}
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error instanceof Error?error.message:'BROWSER_QA_FAILED');process.exitCode=1;});
