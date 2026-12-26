/** Browser component acceptance, isolated temporary Next app.
 * Uses real cashier controls, draft validation and invoice arithmetic.
 * HTTP responses are fixtures; actual staff routes and SQL are verified separately.
 * Never installs dependencies or writes into the production source tree. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {resolve,dirname,join}=require('node:path');
const {spawn,execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
const root=process.cwd(),website=resolve(process.argv[2]||'');
const pin='f8d3a17430c475e4a9211f5013cf696371f29409';
if(process.env.CI!=='true'||!process.env.RUNNER_TEMP||process.env.DB_SERVER||process.env.CLOUD_DB_SERVER||process.env.LOCAL_DB_SERVER||
 website===root||execFileSync('git',['rev-parse','HEAD'],{cwd:website,encoding:'utf8'}).trim()!==pin)throw Error('UNSAFE_BROWSER_FIXTURE');
const {chromium,expect}=createRequire(resolve(website,'package.json'))('@playwright/test');
const origin='http://127.0.0.1:3114';
const source=[
 'package.json','tsconfig.json','postcss.config.mjs','src/app/globals.css','src/app/legacy-dark-bridge.css',
 'src/components/pos/PermanentReferralControls.tsx','src/components/pos/PosReferralPreview.tsx','src/components/pos/PosReferrerFinder.tsx',
 'src/components/pos/PosReferralRewardWallet.tsx','src/components/pos/PosOwnReferralCode.tsx','src/components/pos/PosCutClubGems.tsx','src/components/pos/PosReferralTree.tsx','src/components/ui/button.tsx','src/components/ui/input.tsx',
 'src/lib/utils.ts','src/lib/theme.ts','src/lib/reportMonthUtils.ts','src/lib/types.ts',
 'src/lib/catalog/groomOptionalAddons.ts','src/lib/sales/service-line-totals.ts','src/hooks/useSaleState.ts',
 ...['posUnifiedWallet','posReferralDraft','dynamicPosPreviewContract','posReferralPreview','programDraftContract','programRules','programBudget','referralLapsed'].map(x=>'src/lib/referrals/'+x+'.ts')
];
const layout="import './globals.css';import {getThemeTokens,themeTokensToCss} from '@/lib/theme';export default function Layout({children}:{children:React.ReactNode}){return <html lang='ar' dir='rtl'><head><style>{':root{'+themeTokensToCss(getThemeTokens('light'))+'}'}</style></head><body>{children}</body></html>}";
const fixture=[
 "'use client';",
 "import {useState} from 'react';",
 "import PermanentReferralControls from '@/components/pos/PermanentReferralControls';",
 "import {referralDraftStale,referralDraftPayload,createVoucherDraft,createCreditDraft,createCampaignDraft,type PosReferralDraft} from '@/lib/referrals/posReferralDraft';",
 "import {computeInvoiceItemsTotals} from '@/lib/sales/service-line-totals';",
 "export default function Page(){",
 "const [client,setClient]=useState(7),[qty,setQty]=useState(1),[draft,setDraft]=useState<PosReferralDraft|null>(null),[readOnly,setReadOnly]=useState(false);",
 "const key=JSON.stringify([client,qty]),items=[{proId:39,sPrice:200,qty,bonus:0}];",
 "const totals=computeInvoiceItemsTotals(items,draft&&'creditMinor' in draft?{discountValue:draft.creditMinor/100}:{discountPercent:draft?.percent??0});",
 "const stale=referralDraftStale(draft,key,totals.headerDiscountPercent,totals,false);",
 "return <main className='mx-auto max-w-xl p-3 space-y-3'>",
 "<button onClick={()=>setReadOnly(true)}>معاينة فقط</button><button onClick={()=>setClient(c=>c===7?8:7)}>تغيير العميل</button><button onClick={()=>setQty(q=>q===1?2:1)}>تغيير السلة</button>",
 "<p data-testid='client'>{client}</p><p data-testid='total'>{totals.grandTotal.toFixed(2)}</p>",
 "<PermanentReferralControls clientId={client} saving={false} active={!!draft} stale={stale} canApply={!draft} code={draft&&'code'in draft?draft.code:null} voucherId={draft&&'voucherId'in draft?draft.voucherId:null} percent={draft?.percent} creditMinor={draft&&'creditMinor'in draft?draft.creditMinor:undefined} walletEnabled",
 " onCode={()=>{throw Error('UNEXPECTED_LEGACY_CODE')}} onVoucher={()=>{throw Error('UNEXPECTED_LEGACY_WALLET')}} onClear={()=>setDraft(null)}",
 " dynamic={{readOnly,key:key+String(readOnly),items,onApply:(code,id,quote)=>{if(id===client)setDraft(createCampaignDraft(key,totals.subTotal,code,quote))}}}",
 " unified={{readOnly,subtotalMinor:Math.round(totals.subTotal*100),onVoucher:(v,id)=>{if(id===client)setDraft(createVoucherDraft(key,totals.subTotal,v))},onCredit:(minor,id)=>{if(id===client)setDraft(createCreditDraft(key,totals.subTotal,minor))}}}/>",
 "<button data-testid='save' disabled={!draft||stale}>حفظ تجريبي</button><pre data-testid='payload' className='whitespace-pre-wrap break-all'>{JSON.stringify(referralDraftPayload(draft))}</pre></main>}"
].join('\n');
async function main(){
 const dir=fs.mkdtempSync(join(process.env.RUNNER_TEMP,'cashier-referral-ui-'));
 let child,browser;
 try{
  for(const file of source){const target=join(dir,file);fs.mkdirSync(dirname(target),{recursive:true});fs.copyFileSync(resolve(root,file),target);}
  fs.symlinkSync(resolve(root,'node_modules'),join(dir,'node_modules'),'dir');
  fs.writeFileSync(join(dir,'src/app/layout.tsx'),layout);
  fs.writeFileSync(join(dir,'src/app/page.tsx'),fixture);
  child=spawn(process.execPath,[resolve(root,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port','3114'],{
   cwd:dir,detached:true,stdio:'inherit',env:{...process.env,NEXT_TELEMETRY_DISABLED:'1',NODE_ENV:'development'}
  });
  let ready=false;const deadline=Date.now()+120000;
  while(Date.now()<deadline){if(child.exitCode!==null)throw Error('FIXTURE_EXITED');
   try{const r=await fetch(origin,{signal:AbortSignal.timeout(30000)});await r.arrayBuffer();if(r.ok){ready=true;break;}}catch{}
   await new Promise(r=>setTimeout(r,1000));
  }
  assert(ready,'cashier fixture not ready');
  browser=await chromium.launch({headless:true});
  const quote={programId:'11111111-1111-4111-8111-111111111111',version:1,lifecycleRevision:2,friendDiscountBps:4000,grandTotalMinor:12000,unit:'COINS',awardUnits:250,monthKey:'2026-12'};
  for(const viewport of [{width:390,height:844},{width:1280,height:900}]){
   const context=await browser.newContext({viewport,serviceWorkers:'block'});
   let deny=false,readOnly=false;const errors=[];
   await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/api/pos/referrals/wallet'){
     assert.equal(url.searchParams.get('mode'),readOnly?'unified-read':'unified');
     const clientId=Number(url.searchParams.get('clientId'));
     return route.fulfill({json:{ok:true,previewOnly:true,disposableCheckout:!readOnly,financiallyEnabled:false,clientId,
      coins:clientId===7?750:null,promoCreditMinor:clientId===7?5000:0,creditEarnedMinor:clientId===7?5000:0,creditSpentMinor:0,
      creditCheckoutAvailable:!readOnly,vouchers:clientId===7?[{voucherId:11,discountBps:3000,source:'PROGRAM',redemptionEnabled:!readOnly},
       {voucherId:12,discountBps:2000,source:'LEGACY',redemptionEnabled:!readOnly}]:[]}});
    }
    if(url.pathname==='/api/pos/referrals/own-code'){
     const clientId=Number(url.searchParams.get('clientId'));
     return route.fulfill({json:clientId===7?{ok:true,clientId,status:'ACTIVE',code:'CUT-0123456789ABCDEF01234567',successfulReferrals:2,whatsappTo:'201001234567'}
      :{ok:true,clientId,status:'NOT_YET',code:null,successfulReferrals:0,whatsappTo:null}});
    }
    if(url.pathname==='/api/pos/cut-club/gems'){
     const clientId=Number(url.searchParams.get('clientId'));
     return route.fulfill({json:{ok:true,clientId,gems:4,gemTier:'SILVER',gemTierName:'Silver',nextTier:{code:'GOLD',name:'Gold',gemsNeeded:6},
      currentTierName:'Guest',effectiveTierName:'Silver',raisedByGems:true,history:[]}});
    }
    if(url.pathname==='/api/pos/referrals/dynamic-preview'){
     const body=route.request().postDataJSON();
     assert.equal(body.clientId,8);assert.equal(body.items[0].qty,1);
     if(readOnly)return route.fulfill({json:{ok:true,kind:'MATCH',previewOnly:true,financiallyEnabled:false,checkoutAvailable:false,friendDiscountBps:4000,subtotalMinor:20000,discountMinor:8000,payableMinor:12000}});
     return route.fulfill({json:deny?{ok:true,kind:'BLOCKED',checkoutAvailable:false}:{ok:true,kind:'MATCH',checkoutAvailable:true,disposableCheckout:true,
      programId:quote.programId,version:1,lifecycleRevision:2,friendDiscountBps:4000,subtotalMinor:20000,discountMinor:8000,payableMinor:12000,quote}});
    }
    // Referral tree is off by default: the cashier panel must hide itself.
    if(url.pathname==='/api/pos/cut-club/referral-tree')return route.fulfill({status:503,json:{ok:false,code:'TREE_NOT_READY'}});
    if(url.pathname.startsWith('/api/'))return route.abort();
    return route.continue();
   });
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin);
   // A click before hydration does nothing in dev mode; click until the panel is open.
   const panel=page.getByRole('button',{name:'إحالات ومكافآت CUT CLUB'});
   await expect(async()=>{if(await panel.getAttribute('aria-expanded')!=='true')await panel.click();await expect(panel).toHaveAttribute('aria-expanded','true',{timeout:1000});}).toPass({timeout:20000});
   await expect(page.getByTestId('pos-own-referral-code-value')).toHaveText('CUT-0123456789ABCDEF01234567');
   await expect(page.getByTestId('pos-cut-club-gems-count')).toHaveText('4');
   await expect(page.getByTestId('pos-cut-club-gems-tier')).toHaveText('Silver');
   await expect(page.getByTestId('pos-referral-tree')).toHaveCount(0);
   await expect(page.getByTestId('pos-own-referral-whatsapp')).toHaveAttribute('href',/^https:\/\/wa\.me\/201001234567\?text=/);
   const wallet=page.getByTestId('unified-rewards');
   await expect(wallet).toContainText('750 CC');await expect(wallet).toContainText('50.00');
   const input=page.getByRole('textbox',{name:'قيمة رصيد الإحالات'}),credit=page.getByRole('button',{name:'استخدام الرصيد'});
   for(const invalid of ['0','50.01','1.001','-1']){await input.fill(invalid);await expect(credit).toBeDisabled();}
   await input.fill('30');await credit.click();await expect(page.getByTestId('total')).toHaveText('170.00');
   assert.deepEqual(JSON.parse(await page.getByTestId('payload').innerText()),{dynamicReferralQuote:{kind:'CREDIT_REDEMPTION',amountMinor:3000}});
   await expect(page.getByTestId('save')).toBeEnabled();
   await page.getByRole('button',{name:'تغيير السلة'}).click();await expect(page.getByTestId('save')).toBeDisabled();
   await expect(page.getByLabel('خصم الإحالة المطبق')).toContainText('الفاتورة اتغيرت');
   await page.getByRole('button',{name:'إلغاء خصم الإحالة'}).click();
   await page.getByRole('button',{name:'تغيير السلة'}).click();
   await expect(wallet).toBeVisible();
   await wallet.locator('div').filter({has:page.getByText('قسيمة خصم 30%',{exact:true})}).filter({has:page.getByRole('button',{name:'تطبيق',exact:true})}).last().getByRole('button',{name:'تطبيق',exact:true}).click();
   await expect(page.getByTestId('total')).toHaveText('140.00');
   assert.deepEqual(JSON.parse(await page.getByTestId('payload').innerText()),{referralVoucherId:11,dynamicReferralQuote:{kind:'VOUCHER_REDEMPTION',discountBps:3000}});
   await page.getByRole('button',{name:'تغيير العميل'}).click();await expect(page.getByTestId('save')).toBeDisabled();
   await page.getByRole('button',{name:'إلغاء خصم الإحالة'}).click();
   await expect(wallet).toContainText('0.00');await expect(wallet).not.toContainText('750 CC');await expect(wallet.getByRole('button',{name:'تطبيق',exact:true})).toHaveCount(0);
   await page.getByTestId('referral-code-input').fill('CUT-1123456789ABCDEF01234567');
   await page.getByTestId('referral-check-button').click();await expect(page.getByTestId('dynamic-referral-result')).toContainText('250 كوين');
   await page.getByTestId('dynamic-referral-apply').click();await expect(page.getByTestId('total')).toHaveText('120.00');
   assert.deepEqual(JSON.parse(await page.getByTestId('payload').innerText()),{referralCode:'CUT-1123456789ABCDEF01234567',dynamicReferralQuote:quote});
   await page.getByRole('button',{name:'إلغاء خصم الإحالة'}).click();
   deny=true;await page.getByTestId('referral-code-input').fill('CUT-1123456789ABCDEF01234567');
   await page.getByTestId('referral-check-button').click();await expect(page.getByTestId('pos-referral-preview').getByRole('alert')).toContainText('وصل للحد المسموح');
   await expect(page.getByTestId('dynamic-referral-apply')).toHaveCount(0);
   await expect(page.getByTestId('referral-apply-button')).toHaveCount(0);
   await expect(page.getByTestId('total')).toHaveText('200.00');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow');
   assert.deepEqual(errors,[]);
   readOnly=true;await page.getByRole('button',{name:'معاينة فقط',exact:true}).click();
   await page.getByTestId('referral-code-input').fill('CUT-1123456789ABCDEF01234567');
   await page.getByTestId('referral-check-button').click();
   await expect(page.getByTestId('dynamic-referral-read-result')).toContainText('120');
   await expect(page.getByTestId('dynamic-referral-apply')).toHaveCount(0);
   await expect(page.getByTestId('referral-apply-button')).toHaveCount(0);
   await page.getByRole('button',{name:'تغيير العميل'}).click();
   await expect(wallet).toContainText('750 CC');
   await expect(wallet.getByRole('button',{name:'تطبيق',exact:true})).toHaveCount(2);
   for(const apply of await wallet.getByRole('button',{name:'تطبيق',exact:true}).all())await expect(apply).toBeDisabled();
   await expect(wallet.getByRole('button',{name:'استخدام الرصيد'})).toHaveCount(0);
   await expect(page.getByTestId('total')).toHaveText('200.00');
   await expect(page.getByTestId('save')).toBeDisabled();
   assert.deepEqual(JSON.parse(await page.getByTestId('payload').innerText()),{});
   await context.close();
   console.log('CASHIER_REFERRAL_COMPONENT_BROWSER PASS '+viewport.width+'px: credit, voucher, coins, stale draft, no fallback');
  }
 }finally{
  if(browser)await browser.close();
  if(child){try{process.kill(-child.pid,'SIGTERM');}catch{}await new Promise(r=>setTimeout(r,800));try{process.kill(-child.pid,'SIGKILL');}catch{}}
  fs.rmSync(dir,{recursive:true,force:true});
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
