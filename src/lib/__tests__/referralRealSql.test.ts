import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {NextRequest,NextResponse} from 'next/server';
// Only the staff authentication boundary is mocked for the admin route.
// No actual staff sessions, external HTTP or production credentials are used.
const adminAuth=vi.hoisted(()=>({requireAdmin:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({
 requireAdmin:adminAuth.requireAdmin,isAuthResult:(v:unknown)=>!(v instanceof Response),
}));
const otpProvider=vi.hoisted(()=>({send:vi.fn(),verify:vi.fn()}));
vi.mock('@/lib/integrations/drvowaClient',()=>({
 sendDrvowaCutClubOtp:otpProvider.send,verifyDrvowaCutClubOtp:otpProvider.verify,
}));
import mssql from 'mssql';
vi.mock('server-only',()=>({}));
let pool:mssql.ConnectionPool|null=null;
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default,getPool:async()=>{if(!pool)throw Error('POOL_REQUIRED');return pool;}}));
import {preparePosReferral,finalizePosReferral} from '@/lib/referrals/posReferralTransaction';
import {enrollDisposableDynamicAwardTransaction,disposableDynamicCheckoutEnabled,assertRollbackReferralWriterTransaction} from '@/lib/referrals/programWriterRollbackGuard';
import {readDisposableDynamicCheckoutPricing} from '@/lib/referrals/programWriterRollbackTransaction';
import {priceFirstVisitReferral,priceReferralRewardVoucher,priceReferralAtBasisPoints} from '@/lib/referrals/referralCheckoutPolicy';
import {computeInvoiceItemsTotals} from '@/lib/sales/service-line-totals';
import {reserveSaleRequest,completeSaleRequest,createSaleIdempotencyIntent,lookupCommittedSaleReplay} from '@/lib/sales/saleRequestIdempotency.service';
import {reverseReferralInvoiceOnFullRefund,getReferralRefundAuditSnapshot} from '@/lib/referrals/referralInvoiceRefund.service';
import {assertReferralInvoiceNotMutated} from '@/lib/referrals/referralInvoiceMutationGuard';
import {listTenantReferralRewardWallet} from '@/lib/referrals/referralRewardWallet.service';
import {getTenantReferralAdminDashboard} from '@/lib/referrals/referralAdminDashboard.service';
import {listReferralDrafts,saveReferralDraft,listReferralDraftScope} from '@/lib/referrals/programDraftRepository';
import {permanentReferralPreset} from '@/lib/referrals/programRules';
import {readProgramLifecycle,changeProgramLifecycle} from '@/lib/referrals/programLifecycleRepository';
import {recordDisposableReferralAllocation,recordRollbackWriterReferralAllocation} from '@/lib/referrals/programAllocationRepository';
import {redeemDisposableProgramVoucher} from '@/lib/referrals/programVoucherFixtureRedemption';
import {readDisposableReferralCredit,spendDisposableReferralCredit,restoreDisposableReferralCredit} from '@/lib/referrals/programCreditFixtureLedger';
import {priceReferralCredit} from '@/lib/referrals/programCreditPricing';
import {readDisposableCustomerSegments} from '@/lib/referrals/programSegmentFixtureRepository';
import {previewDisposableReferralProgram} from '@/lib/referrals/programSelectionFixtureRepository';
import {executeDisposableDynamicReferralSale,disposableReferralQuote} from '@/lib/referrals/programSaleFixtureTransaction';
import {selectReferralProgram} from '@/lib/referrals/programRules';
import {readDisposableMonthlyChallenge} from '@/lib/referrals/programChallengeReadFixture';
import {readDisposableReferralProgramAnalytics} from '@/lib/referrals/programAnalyticsFixture';
import {readPosOwnReferralCode} from '@/lib/referrals/posOwnReferralCode';
import {loadReferralCreditMinor} from '@/lib/cut-club/memberWalletRead';
import {GET as getProgramAnalytics} from '@/app/api/admin/cut-club/referrals/programs/analytics/route';
import {parseProgramAnalyticsResponse} from '@/lib/referrals/programAnalyticsContract';
import {readDisposableReferralReview} from '@/lib/referrals/programReviewFixture';
import {GET as getProgramReview} from '@/app/api/admin/cut-club/referrals/programs/review/route';
import {parseReferralReviewResponse} from '@/lib/referrals/programReviewContract';
import {readDisposableUnifiedRewards} from '@/lib/referrals/programUnifiedRewardsFixture';
import {startCutClubOtp,verifyCutClubOtp,logoutCutClubSession} from '@/lib/cut-club/memberOtp';
import {GET as getDynamicRewards,POST as postDynamicRewards,OPTIONS as optionsDynamicRewards} from '@/app/api/public/cut-club/referrals/rewards/route';
import {GET as getRewardCatalog,POST as postRewardCatalog,OPTIONS as optionsRewardCatalog} from '@/app/api/public/cut-club/rewards/route';
const enabled=process.env.CI==='true'&&process.env.REFERRAL_EPHEMERAL_SQL==='1'&&process.env.DECEMBER_EPHEMERAL_SQL==='1'&&process.env.CUT_CLUB_EPHEMERAL_SQL==='1'&&process.env.CUT_CLUB_EPHEMERAL_HOST==='127.0.0.1'&&!process.env.DB_SERVER&&!process.env.CLOUD_DB_SERVER;
const tenant='413d433e-f36b-1410-8820-009ec495c7e1',foreign='513d433e-f36b-1410-8820-009ec495c7e2';
async function atomic<T>(fn:(tx:mssql.Transaction)=>Promise<T>){const tx=new mssql.Transaction(pool!);await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);try{const v=await fn(tx);await tx.commit();return v;}catch(e){await tx.rollback().catch(()=>null);throw e;}}
const line={proId:9,sPrice:200,qty:1,bonus:0,dis:0,disVal:0};
type Spec={id:number;client:number;branch?:number;code?:string;voucher?:number;requestId?:string;method?:number;split?:boolean;forceRollback?:boolean;underpay?:boolean;price?:number;tenantId?:string};
function intent(s:Spec){return createSaleIdempotencyIntent({tenantId:s.tenantId??tenant,userId:1,branchId:s.branch??1,rawRequestId:s.requestId??randomUUID(),payload:{clientId:s.client,code:s.code??null,voucher:s.voucher??null,method:s.method??1,split:s.split??false,price:s.price??200}})!;}
/** Uses actual shared transaction services with a minimal synthetic persisted invoice fixture.
 * Does not exercise either legacy invoice writer or treasury/stock/audited HTTP route. */
async function sale(s:Spec,req=intent(s)){
 return atomic(async tx=>{
  const reservation=await reserveSaleRequest(tx,req);
  if(reservation?.kind==='replay')return reservation.result.invID;
  const item={...line,sPrice:s.price??200};
  const totals=s.code?priceFirstVisitReferral([item],{}):s.voucher?priceReferralRewardVoucher([item],{}):computeInvoiceItemsTotals([item],{});
  const amount=totals.grandTotal;
  const activeAllocations=s.split?[{paymentMethodId:1,amount:amount/2},{paymentMethodId:2,amount:amount/2}]:[{paymentMethodId:s.method??1,amount}];
  const prep=await preparePosReferral(tx,{tenantId:s.tenantId??tenant,clientId:s.client,referralCode:s.code,referralVoucherId:s.voucher,items:[item],computed:totals,activeAllocations,headerPaymentMethodId:s.split?3:s.method??1,isSplitPayment:!!s.split});
  await new mssql.Request(tx).input('id',mssql.Int,s.id).input('client',mssql.Int,s.client).input('branch',mssql.Int,s.branch??1).input('subtotal',mssql.Decimal(10,2),totals.subTotal).input('discount',mssql.Decimal(10,2),totals.headerDiscountValue).input('percent',mssql.Decimal(10,2),totals.headerDiscountPercent).input('total',mssql.Decimal(10,2),amount).query(`
    INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
    VALUES(@id,N'مبيعات',@client,@branch,@subtotal,@discount,@total,0,N'no',@total,@percent);
  `);
  for(const p of activeAllocations)await new mssql.Request(tx).input('id',mssql.Int,s.id).input('amount',mssql.Decimal(10,2),s.underpay?p.amount-1:p.amount).query("INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(@id,N'مبيعات',@amount)");
  await finalizePosReferral(tx,prep,{invID:s.id,invType:'مبيعات',expectedGrandTotal:amount});
  await completeSaleRequest(tx,reservation,{invID:s.id,invType:'مبيعات'});
  if(s.forceRollback)throw Error('FORCED_ROLLBACK');
  return s.id;
 });
}
async function row(query:string){return (await pool!.request().query(query)).recordset[0];}
function analyticsRequest(programId:string,month='2026-12',extra=''){
 return new NextRequest('http://localhost/api/admin/cut-club/referrals/programs/analytics?'+
  new URLSearchParams({programId,month})+extra);
}
async function adminReport(programId:string,month='2026-12'){
 adminAuth.requireAdmin.mockResolvedValue({tenantId:tenant,userId:7});
 const response=await getProgramAnalytics(analyticsRequest(programId,month));
 expect(response.status).toBe(200);
 expect(response.headers.get('cache-control')).toBe('private, no-store');
 expect(response.headers.get('access-control-allow-origin')).toBeNull();
 return parseProgramAnalyticsResponse(await response.json(),programId,month);
}
async function refund(id:number,fail=false){return atomic(async tx=>{
 const snapshot=await getReferralRefundAuditSnapshot(tx,tenant,id);expect(snapshot).not.toBeNull();
 const result=await reverseReferralInvoiceOnFullRefund(tx,{tenantId:tenant,invoiceId:id});
 await new mssql.Request(tx).input('id',mssql.Int,id).query("DELETE dbo.TblinvServPayment WHERE invID=@id; DELETE dbo.TblinvServHead WHERE invID=@id;");
 if(fail)throw Error('REFUND_ROLLBACK');return result;
});}
describe.skipIf(!enabled)('permanent referrals real SQL shared services / disposable synthetic invoice fixture',()=>{
 beforeAll(async()=>{
  const password=process.env.CUT_CLUB_EPHEMERAL_AGENT_PASSWORD;if(!password)throw Error('FIXTURE_PASSWORD_REQUIRED');
  pool=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},requestTimeout:20000,pool:{max:6,min:0}}).connect();
  expect(await row("SELECT DB_NAME() db,SUSER_SNAME() login")).toEqual({db:'last132_agent',login:'drvo_agent'});
  for(const k of ['POS_REFERRAL_CHECKOUT_ENABLED','POS_REFERRAL_REDEEM_ENABLED','POS_REFERRAL_REVERSAL_ENABLED','POS_SALE_IDEMPOTENCY_ENABLED','POS_REFERRAL_ADMIN_ENABLED','REFERRAL_PROGRAM_DRAFTS_ENABLED','REFERRAL_PROGRAM_ANALYTICS_ENABLED'])vi.stubEnv(k,'true');
 });
 afterAll(async()=>{vi.unstubAllEnvs();await pool?.close();pool=null;});
 it('verifies all four immutable financial migration definitions against the actual disposable schema',async()=>{
  const {DRVO_MIGRATIONS}=await import('../../../scripts/drvo/migrations');
  const financial=DRVO_MIGRATIONS.filter(m=>m.migrationId>=45&&m.migrationId<=48);
  expect(financial.map(m=>m.migrationId)).toEqual([45,46,47,48]);
  for(const migration of financial){
   const result=await migration.verify({pool:pool!,database:'last132_agent',appCommitSha:null});
   expect(result,'financial schema '+migration.migrationId).toEqual({ok:true,failures:[]});
  }
 },30000);
 it('persists immutable draft versions, tenant-owned scopes, conflict protection and audit on disposable SQL',async()=>{
   const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
   const input={programId:null,expectedVersion:0,name:'Monthly draft',rules:{...rules,branchIds:[1],serviceIds:[9]}};
   const scope=await listReferralDraftScope(tenant);
   expect(scope.branches.map((r:{id:number})=>r.id)).toEqual([1,2]);
   expect(scope.services.map((r:{id:number})=>r.id)).toContain(9);
   expect(scope.services.map((r:{id:number})=>r.id)).not.toContain(199);
   await expect(saveReferralDraft(tenant,1,{...input,rules:{...input.rules,branchIds:[99]}})).rejects.toMatchObject({code:'INVALID_SCOPE'});
   await expect(saveReferralDraft(tenant,1,{...input,rules:{...input.rules,serviceIds:[199]}})).rejects.toMatchObject({code:'INVALID_SCOPE'});
   const saved=await saveReferralDraft(tenant,1,input);
   expect(saved.version).toBe(1);
   const update={...input,programId:saved.programId,expectedVersion:1,rules:{...input.rules,friendDiscountBps:3000}};
   await expect(saveReferralDraft(foreign,1,update)).rejects.toMatchObject({code:'DRAFT_NOT_FOUND'});
   const results=await Promise.allSettled([saveReferralDraft(tenant,2,update),saveReferralDraft(tenant,3,update)]);
   expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
   const rejected=results.find(r=>r.status==='rejected') as PromiseRejectedResult;
   expect(rejected.reason).toMatchObject({code:'VERSION_CONFLICT'});
   const latest=await listReferralDrafts(tenant);
   expect(latest.rows).toHaveLength(1);
   expect(latest.rows[0]).toMatchObject({programId:saved.programId,version:2,rules:{friendDiscountBps:3000}});
   expect((await listReferralDrafts(foreign)).rows).toEqual([]);
   const rows=(await pool!.request().input('program',mssql.UniqueIdentifier,saved.programId).query(
     'SELECT Version,RulesJson,CreatedByUserId FROM dbo.ReferralProgramDraftVersion WHERE ProgramId=@program ORDER BY Version'
   )).recordset;
   expect(rows.map(r=>r.Version)).toEqual([1,2]);
   expect(JSON.parse(rows[0].RulesJson).friendDiscountBps).toBe(5000);
   expect(rows[0].CreatedByUserId).toBe(1);
   expect([2,3]).toContain(rows[1].CreatedByUserId);
 },30000);
 it('approves immutable versions and records lifecycle changes without activating finance on disposable SQL',async()=>{
   const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
   const saved=await saveReferralDraft(tenant,1,{programId:null,expectedVersion:0,name:'Lifecycle test',rules:{...rules,startsAtUtc:'2099-01-01T00:00:00Z',endsAtUtc:'2099-02-01T00:00:00Z'}});
   const cmd={programId:saved.programId,expectedRevision:0,programVersion:1,action:'APPROVE' as const};
   expect(await readProgramLifecycle(tenant,saved.programId)).toMatchObject({phase:'DRAFT',financiallyEnabled:false});
   await expect(changeProgramLifecycle(foreign,1,cmd)).rejects.toMatchObject({code:'DRAFT_NOT_FOUND'});
   const a=await changeProgramLifecycle(tenant,1,cmd);
   expect(a).toMatchObject({phase:'SCHEDULED',financiallyEnabled:false,event:{revision:1,programVersion:1,state:'APPROVED'}});
   await saveReferralDraft(tenant,2,{programId:saved.programId,expectedVersion:1,name:'Lifecycle test',rules:{...rules,friendDiscountBps:2500}});
   expect(await readProgramLifecycle(tenant,saved.programId)).toMatchObject({latestDraftVersion:2,event:{programVersion:1},phase:'SCHEDULED'});
   await expect(changeProgramLifecycle(tenant,2,cmd)).rejects.toMatchObject({code:'LIFECYCLE_CONFLICT'});
   const p=await changeProgramLifecycle(tenant,2,{...cmd,expectedRevision:1,action:'PAUSE'});
   expect(p.phase).toBe('PAUSED');
   const resumed=await changeProgramLifecycle(tenant,3,{...cmd,expectedRevision:2,action:'RESUME'});
   expect(resumed.phase).toBe('SCHEDULED');
   const end=await changeProgramLifecycle(tenant,3,{...cmd,expectedRevision:3,action:'END'});
   expect(end.phase).toBe('ENDED');
   await expect(changeProgramLifecycle(tenant,3,{...cmd,expectedRevision:4,programVersion:2})).rejects.toMatchObject({code:'PROGRAM_ENDED'});
   const events=(await pool!.request().input('program',mssql.UniqueIdentifier,saved.programId).query('SELECT Revision,ProgramVersion,ActorUserId FROM dbo.ReferralProgramLifecycleEvent WHERE ProgramId=@program ORDER BY Revision')).recordset;
   expect(events.map(e=>[e.Revision,e.ProgramVersion,e.ActorUserId])).toEqual([[1,1,1],[2,1,2],[3,1,3],[4,1,3]]);
 },30000);
 it('proves paid activation, rollback, cross-branch first-visit race, same-request replay, reward race and refunds',async()=>{
  const owner={id:6201,client:201};await sale(owner);
  const code=String((await row("SELECT Code FROM dbo.TblReferralCustomerCode WHERE ReferrerClientID=201")).Code);
  expect(code).toMatch(/^CUT-[0-9A-F]{24}$/);
  await sale({id:6202,client:201,branch:2});
  expect(await row("SELECT COUNT(*) n,MIN(Code) code FROM dbo.TblReferralCustomerCode WHERE ReferrerClientID=201")).toEqual({n:1,code});
  await expect(sale({id:6203,client:203,code,forceRollback:true})).rejects.toThrow('FORCED_ROLLBACK');
  expect(await row("SELECT COUNT(*) n FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=203")).toEqual({n:0});
  expect(await row("SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID=6203")).toEqual({n:0});
  expect(await row("SELECT COUNT(*) n FROM dbo.TblReferralDiscountVoucher")).toEqual({n:0});
  await expect(sale({id:6204,client:207,code,underpay:true})).rejects.toMatchObject({code:'REFERRAL_INVOICE_NOT_PAID'});
  await expect(sale({id:6205,client:208,code,method:99})).rejects.toMatchObject({code:'REFERRAL_NOT_ELIGIBLE'});
  await expect(sale({id:6206,client:208,code,price:1})).rejects.toMatchObject({code:'REFERRAL_DISCOUNT_CONFLICT'});
  await expect(sale({id:6207,client:70,code,tenantId:foreign,branch:99})).rejects.toMatchObject({code:'REFERRAL_NOT_ELIGIBLE'});
  await expect(sale({id:6208,client:201,code})).rejects.toMatchObject({code:'REFERRAL_NOT_ELIGIBLE'});
  const race=await Promise.allSettled([sale({id:6210,client:202,code,branch:1,split:true}),sale({id:6211,client:202,code,branch:2,split:true})]);
  expect(race.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const source=(race.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<number>).value;
  expect(await row("SELECT GrandTotal total,Payment paid,Dis pct FROM dbo.TblinvServHead WHERE invID IN(6210,6211)")).toEqual({total:100,paid:100,pct:50});
  expect(await row("SELECT COUNT(*) n,SUM(PayValue) amount FROM dbo.TblinvServPayment WHERE invID IN(6210,6211)")).toEqual({n:2,amount:100});
  expect(await row("SELECT COUNT(*) n FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=202 AND Status=N'APPLIED'")).toEqual({n:1});
  const rewards=await listTenantReferralRewardWallet({tenantId:tenant,clientId:201});expect(rewards).toHaveLength(1);
  const voucher=rewards[0].voucherId;
  const retry={id:6220,client:204,requestId:randomUUID()};
  const request=intent(retry);
  const repeated=await Promise.all([sale(retry,request),sale({...retry,id:6221},request)]);
  expect(repeated).toEqual([repeated[0],repeated[0]]);
  expect(await lookupCommittedSaleReplay(pool!,request)).toMatchObject({invID:repeated[0],replayed:true});
  expect(await row("SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID IN(6220,6221)")).toEqual({n:1});
  await expect(lookupCommittedSaleReplay(pool!,{...request,branchId:2})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
  const redemption=await Promise.allSettled([sale({id:6230,client:201,voucher,branch:1}),sale({id:6231,client:201,voucher,branch:2})]);
  expect(redemption.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const used=(redemption.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<number>).value;
  expect(await row("SELECT GrandTotal total,Dis pct FROM dbo.TblinvServHead WHERE invID IN(6230,6231)")).toEqual({total:160,pct:20});
  expect(await listTenantReferralRewardWallet({tenantId:tenant,clientId:201})).toHaveLength(0);
  await expect(atomic(tx=>assertReferralInvoiceNotMutated(tx,tenant,source))).rejects.toMatchObject({status:409});
  await expect(atomic(tx=>assertReferralInvoiceNotMutated(tx,tenant,used))).rejects.toMatchObject({status:409});
  // A ledger pointer alone must never authorize a refund after its original
  // customer identity is changed. Roll back every deliberately corrupt fixture
  // even if the service incorrectly accepts the refund.
  for(const [invoiceId,wrongClient] of [[source,201],[used,202]]){
   await expect(atomic(async tx=>{
    await new mssql.Request(tx).input('id',mssql.Int,invoiceId).input('client',mssql.Int,wrongClient)
      .query("UPDATE dbo.TblinvServHead SET ClientID=@client WHERE invID=@id AND invType=N'مبيعات';");
    await reverseReferralInvoiceOnFullRefund(tx,{tenantId:tenant,invoiceId});
    throw Error('MISMATCHED_REFUND_OWNER_ACCEPTED');
   })).rejects.toMatchObject({code:'REFERRAL_NOT_ELIGIBLE',status:404});
  }
  expect(await row("SELECT Status FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=202")).toEqual({Status:'APPLIED'});
  expect(await row("SELECT Status FROM dbo.TblReferralDiscountVoucher WHERE VoucherID="+voucher)).toEqual({Status:'USED'});
  await expect(refund(source,true)).rejects.toThrow('REFUND_ROLLBACK');
  expect(await row("SELECT Status FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=202")).toEqual({Status:'APPLIED'});
  expect(await refund(source)).toMatchObject({rewardPreserved:true});
  expect(await row("SELECT Status FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=202")).toEqual({Status:'REVERSED'});
  expect(await refund(used)).toMatchObject({voucherRestored:true,voucherId:voucher});
  expect((await listTenantReferralRewardWallet({tenantId:tenant,clientId:201})).map(x=>x.voucherId)).toEqual([voucher]);
  await expect(sale({id:6240,client:202,code,branch:2})).rejects.toMatchObject({code:'REFERRAL_NOT_ELIGIBLE'});
  expect(await row("SELECT COUNT(*) n FROM dbo.TblReferralDiscountVoucher")).toEqual({n:1});
  const dashboard=await getTenantReferralAdminDashboard({tenantId:tenant,view:'claims',status:'all',page:1,search:''});
  expect(dashboard.summary).toMatchObject({successfulReferrals:0,refundedReferrals:1,rewardsIssued:1,rewardsAvailable:1,rewardsUsed:0});
  // Keep a deliberately highest committed request, then remove invoice/payment
  // rows like a legacy delete. The actual allocator must never return that ID.
  const highest={id:990001,client:205,requestId:randomUUID()};
  const highestIntent=intent(highest);
  await sale(highest,highestIntent);
  await atomic(async tx=>{
    await new mssql.Request(tx).query("DELETE dbo.TblinvServPayment WHERE invID=990001; DELETE dbo.TblinvServHead WHERE invID=990001;");
  });
  await expect(lookupCommittedSaleReplay(pool!,highestIntent)).rejects.toMatchObject({code:'IDEMPOTENCY_INCONSISTENT'});
  const {allocateInvID}=await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  vi.stubEnv('POS_SALE_IDEMPOTENCY_ENABLED','false');
  expect(await atomic(tx=>allocateInvID(tx,'TblinvServHead','مبيعات'))).toBe(990002);
  vi.stubEnv('POS_SALE_IDEMPOTENCY_ENABLED','true');
 },90000);
 it('serializes cumulative allocations, replay, rollback and budget race on disposable SQL only',async()=>{
   const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
   const saved=await saveReferralDraft(tenant,1,{programId:null,expectedVersion:0,name:'Allocation fixture',rules:{...rules,friendDiscountBps:3000,
     reward:{kind:'MONTHLY_TIERS',unit:'CREDIT_MINOR',tiers:[{count:1,total:2000},{count:2,total:4500},{count:3,total:7500}]},
     limits:{maxProgramClaims:3,maxReferrerMonthClaims:3,maxProgramRewardUnits:7500,maxReferrerMonthRewardUnits:7500}}});
   await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
   const fixture=await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
     INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES
      (210,@tenant,'01000000210',N'Allocation owner'),(211,@tenant,'01000000211',N'Allocation 1'),
      (212,@tenant,'01000000212',N'Allocation 2'),(213,@tenant,'01000000213',N'Allocation 3'),
      (214,@tenant,'01000000214',N'Allocation 4'),(215,@tenant,'01000000215',N'Allocation rollback');
     INSERT dbo.TblReferralCustomerCode(TenantId,ReferrerClientID,Code,ActivatedAtUtc)
      OUTPUT INSERTED.ReferralCodeID VALUES(@tenant,210,N'CUT-0123456789ABCDEF01234567','2026-12-01T10:00:00');
   `);
   const code=Number(fixture.recordset[0].ReferralCodeID);
   const make=async(tx:mssql.Transaction,id:number,branch:number)=>{
    const invoice=7100+id;
    const priced=priceReferralAtBasisPoints([line],{},3000);
    const r=await new mssql.Request(tx).input('tenant',mssql.UniqueIdentifier,tenant).input('code',mssql.BigInt,code)
     .input('client',mssql.Int,id).input('invoice',mssql.Int,invoice).input('branch',mssql.Int,branch)
     .input('gross',mssql.Decimal(10,2),priced.subTotal).input('discount',mssql.Decimal(10,2),priced.headerDiscountValue)
     .input('paid',mssql.Decimal(10,2),priced.grandTotal).input('pct',mssql.Decimal(5,2),priced.headerDiscountPercent).query(`
      INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
        VALUES(@invoice,N'مبيعات',@client,@branch,@gross,@discount,@paid,0,N'no',@paid,@pct);
      INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(@invoice,N'مبيعات',@paid);
      INSERT dbo.TblReferralVisitClaim(TenantId,ReferralCodeID,ReferrerClientID,ReferredClientID,Status,FirstPaidInvID,FirstPaidInvType,AppliedAtUtc)
        OUTPUT INSERTED.ClaimID VALUES(@tenant,@code,210,@client,N'APPLIED',@invoice,N'مبيعات','2026-12-15T10:00:00');
     `);
    return Number(r.recordset[0].ClaimID);
   };
   const allocate=(tx:mssql.Transaction,claimId:number)=>recordDisposableReferralAllocation(tx,{tenantId:tenant,programId:saved.programId,claimId,lines:[line]});
   const challengeInput={tenantId:tenant,clientId:210,programId:saved.programId,asOfUtc:'2026-12-15T12:00:00Z'};
   const challenge=(override:Partial<typeof challengeInput>={})=>atomic(tx=>readDisposableMonthlyChallenge(tx,{...challengeInput,...override}));
   expect(await challenge()).toMatchObject({phase:'IN_WINDOW',qualifyingCount:0,grossAwarded:0,financiallyEnabled:false,next:{remainingReferrals:1,additional:2000}});
   await expect(challenge({tenantId:foreign})).rejects.toMatchObject({code:'CHALLENGE_NOT_FOUND'});
   await expect(challenge({clientId:999999})).rejects.toMatchObject({code:'CHALLENGE_NOT_FOUND'});
   const claim1=await atomic(tx=>make(tx,211,1));
   expect(await row('SELECT GrandTotal total,Dis pct FROM dbo.TblinvServHead WHERE invID=7311')).toEqual({total:140,pct:30});
   await expect(atomic(tx=>recordDisposableReferralAllocation(tx,{tenantId:tenant,programId:saved.programId,claimId:claim1,lines:[{...line,qty:2}]}))).rejects.toMatchObject({code:'ALLOCATION_PRICE_MISMATCH'});
   await expect(atomic(tx=>recordDisposableReferralAllocation(tx,{tenantId:tenant,programId:saved.programId,claimId:claim1,lines:[{...line,sPrice:1}]}))).rejects.toMatchObject({code:'REFERRAL_DISCOUNT_CONFLICT'});
   // Invalid payment evidence must never authorize any reward allocation.
   // Force rollback even if the buggy implementation accepts the fixture.
   for(const mutation of [
    "UPDATE dbo.TblinvServHead SET Payment=GrandTotal+1 WHERE invID=7311 AND invType=N'مبيعات';",
    "INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(7311,N'مبيعات',0);",
    "INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(7311,N'مبيعات',-1),(7311,N'مبيعات',1);",
   ]){
    await expect(atomic(async tx=>{
     await new mssql.Request(tx).query(mutation);
     await allocate(tx,claim1);
     throw Error('UNBALANCED_REWARD_ALLOCATION_ACCEPTED');
    })).rejects.toMatchObject({code:'ALLOCATION_PAID_CLAIM_REQUIRED'});
   }
   expect(await row('SELECT COUNT(*) n FROM dbo.ReferralProgramAllocation WHERE ClaimID='+claim1)).toEqual({n:0});
   expect(await atomic(tx=>allocate(tx,claim1))).toMatchObject({awardUnits:2000,replayed:false,monthKey:'2026-12'});
   expect(await atomic(tx=>allocate(tx,claim1))).toMatchObject({awardUnits:2000,replayed:true});
   expect(await challenge()).toMatchObject({qualifyingCount:1,grossAwarded:2000,next:{remainingReferrals:1,additional:2500}});
   expect(await challenge({clientId:211})).toMatchObject({qualifyingCount:0,grossAwarded:0});
   await expect(atomic(async tx=>{const id=await make(tx,215,1);await allocate(tx,id);throw Error('FORCED_ALLOCATION_ROLLBACK');})).rejects.toThrow('FORCED_ALLOCATION_ROLLBACK');
   expect(await row('SELECT COUNT(*) n FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=215')).toEqual({n:0});
   const claim2=await atomic(tx=>make(tx,212,1));
   expect(await atomic(tx=>allocate(tx,claim2))).toMatchObject({awardUnits:2500,replayed:false});
   expect(await challenge()).toMatchObject({qualifyingCount:2,grossAwarded:4500,next:{remainingReferrals:1,additional:3000}});
   const claim3=await atomic(tx=>make(tx,213,1)),claim4=await atomic(tx=>make(tx,214,2));
   const race=await Promise.allSettled([atomic(tx=>allocate(tx,claim3)),atomic(tx=>allocate(tx,claim4))]);
   expect(race.filter(x=>x.status==='fulfilled')).toHaveLength(1);
   expect((race.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<{awardUnits:number}>).value.awardUnits).toBe(3000);
   expect((race.find(x=>x.status==='rejected') as PromiseRejectedResult).reason).toMatchObject({code:'PROGRAM_CLAIM_LIMIT'});
   const stored=(await pool!.request().input('program',mssql.UniqueIdentifier,saved.programId).query('SELECT COUNT(*) n,SUM(AwardUnits) units FROM dbo.ReferralProgramAllocation WHERE ProgramId=@program')).recordset[0];
   expect(Number(stored.n)).toBe(3);expect(Number(stored.units)).toBe(7500);
   expect(await challenge()).toMatchObject({qualifyingCount:3,grossAwarded:7500,complete:true,next:null});
   const reportInput={tenantId:tenant,programId:saved.programId,monthKey:'2026-12'};
   const report=(override:Partial<typeof reportInput>={})=>atomic(tx=>readDisposableReferralProgramAnalytics(tx,{...reportInput,...override}));
   expect(await report()).toMatchObject({grossClaims:3,appliedClaims:3,reversedClaims:0,reversalRateBps:0,groups:[
     {version:1,unit:'CREDIT_MINOR',grossClaims:3,distinctReferrers:1,positiveAwards:3,grossRewardMinor:7500,grossCoins:null,voucherAllocations:null}]});
   expect(await report({monthKey:'2027-01'})).toMatchObject({grossClaims:0,groups:[],reversalRateBps:null});
   await expect(report({tenantId:foreign})).rejects.toMatchObject({code:'ANALYTICS_PROGRAM_NOT_FOUND'});
   await expect(report({monthKey:'2026-13'})).rejects.toMatchObject({code:'ANALYTICS_INVALID_MONTH'});
   // The actual route, transaction, report SQL and UI response decoder agree.
   expect(await adminReport(saved.programId)).toEqual(await report());
   expect(await adminReport(saved.programId,'2027-01')).toEqual(await report({monthKey:'2027-01'}));
   adminAuth.requireAdmin.mockResolvedValue({tenantId:foreign,userId:7});
   const denied=await getProgramAnalytics(analyticsRequest(saved.programId));
   expect(denied.status).toBe(404);
   expect(await denied.json()).toEqual({ok:false,code:'ANALYTICS_PROGRAM_NOT_FOUND'});
   adminAuth.requireAdmin.mockResolvedValue({tenantId:tenant,userId:7});
   expect((await getProgramAnalytics(analyticsRequest(saved.programId,'2026-12','&tenantId='+foreign))).status).toBe(400);
   vi.stubEnv('REFERRAL_PROGRAM_ANALYTICS_ENABLED','false');
   expect((await getProgramAnalytics(analyticsRequest(saved.programId))).status).toBe(503);
   vi.stubEnv('REFERRAL_PROGRAM_ANALYTICS_ENABLED','true');
   adminAuth.requireAdmin.mockResolvedValue(NextResponse.json({}, {status:403}));
   expect((await getProgramAnalytics(analyticsRequest(saved.programId))).status).toBe(403);
   const reviewInput={...reportInput,thresholds:{minimumClaims:2,reversalRateBps:4000,dailyBurstClaims:3}};
   const review=(override:Partial<typeof reviewInput>={})=>atomic(tx=>readDisposableReferralReview(tx,{...reviewInput,...override}));
   expect(await review()).toMatchObject({reviewedReferrers:1,flagged:[{referrerId:210,grossClaims:3,reversedClaims:0,peakUtcDayClaims:3,signals:['DAILY_REFERRAL_BURST']}],reviewOnly:true,financiallyEnabled:false});
   expect(await review({monthKey:'2027-01'})).toMatchObject({reviewedReferrers:0,flagged:[]});
   await expect(review({tenantId:foreign})).rejects.toMatchObject({code:'REVIEW_PROGRAM_NOT_FOUND'});
   expect(await review({thresholds:{...reviewInput.thresholds,dailyBurstClaims:4}})).toMatchObject({reviewedReferrers:1,flagged:[]});
   vi.stubEnv('REFERRAL_PROGRAM_REVIEW_ENABLED','true');
   const reviewReq=new NextRequest('http://localhost/api/admin/cut-club/referrals/programs/review?'+new URLSearchParams({
     programId:saved.programId,month:'2026-12',minimumClaims:'2',reversalRateBps:'4000',dailyBurstClaims:'3'}));
   adminAuth.requireAdmin.mockResolvedValue({tenantId:tenant,userId:7});
   const reviewRes=await getProgramReview(reviewReq);expect(reviewRes.status).toBe(200);
   expect(parseReferralReviewResponse(await reviewRes.json(),saved.programId,'2026-12',reviewInput.thresholds)).toEqual(await review());
   adminAuth.requireAdmin.mockResolvedValue({tenantId:foreign,userId:7});
   expect((await getProgramReview(reviewReq)).status).toBe(404);
   vi.stubEnv('REFERRAL_PROGRAM_REVIEW_ENABLED','false');
   adminAuth.requireAdmin.mockResolvedValue({tenantId:tenant,userId:7});
   expect((await getProgramReview(reviewReq)).status).toBe(503);
   expect(await challenge({asOfUtc:'2026-12-31T22:00:00Z'})).toMatchObject({monthKey:'2027-01',qualifyingCount:0,grossAwarded:0});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblReferralDiscountVoucher WHERE ReferrerClientID=210')).toEqual({n:0});
   // The earned 75 EGP above is the sole credit source, not a cached balance.
   const creditOwner={tenantId:tenant,clientId:210};
   const balance=()=>atomic(tx=>readDisposableReferralCredit(tx,creditOwner));
   const rewards=()=>atomic(tx=>readDisposableUnifiedRewards(tx,creditOwner));
   // Real local SQL session and route handler; only the external OTP provider
   // is mocked. No listening HTTP server or external request is involved.
   vi.stubEnv('CUT_CLUB_MEMBER_WALLET_ENABLED','true');
   vi.stubEnv('CUT_CLUB_AUTH_TENANT_ID',tenant);
   // The December seed deliberately renames the synthetic member tenant.
   // Keep the auth tenant-code check strict; verify fixture identity first.
   const authTenant=await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant)
    .query('SELECT Code,Status FROM dbo.Tenant WHERE TenantId=@tenant;');
   expect(authTenant.recordset).toEqual([{Code:'CASHER_BOOT',Status:'active'}]);
   vi.stubEnv('CUT_CLUB_AUTH_TENANT_CODE','CASHER_BOOT');
   vi.stubEnv('CUT_CLUB_DYNAMIC_REWARDS_READ_ENABLED','true');
   const testBffKey=randomUUID()+randomUUID();
   vi.stubEnv('CUT_CLUB_BFF_SHARED_KEY',testBffKey);
   otpProvider.send.mockResolvedValue({challengeId:randomUUID(),status:'SENT',
    expiresAtUtc:new Date(Date.now()+240000).toISOString(),resendAfterSec:60,idempotentReplay:false});
   otpProvider.verify.mockImplementation(async (p:{phone:string;purpose:string})=>({
    verified:true,phoneNormalized:p.phone,purpose:p.purpose}));
   const issued=await startCutClubOtp('01000000210','LOGIN');
   const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
   const request=(token=auth.sessionToken,key=testBffKey)=>new NextRequest(
    'http://localhost/api/public/cut-club/referrals/rewards?clientId=230&tenantId='+foreign,
    {headers:{authorization:'Bearer '+key,'x-cut-club-session':token}});
   expect((await getDynamicRewards(request(auth.sessionToken,'invalid'))).status).toBe(401);
   expect(await (await getDynamicRewards(request())).json()).toEqual({ok:true,status:'LINK_REQUIRED',rewards:null});
   const catalogRequest=(token=auth.sessionToken,key=testBffKey)=>new NextRequest(
    'http://localhost/api/public/cut-club/rewards?clientId=70&tenantId='+foreign,
    {headers:{authorization:'Bearer '+key,'x-cut-club-session':token}});
   expect((await getRewardCatalog(catalogRequest(auth.sessionToken,'invalid'))).status).toBe(401);
   const unlinkedCatalog=await getRewardCatalog(catalogRequest());
   expect(unlinkedCatalog.status).toBe(200);
   expect(unlinkedCatalog.headers.get('cache-control')).toContain('no-store');
   expect(unlinkedCatalog.headers.get('access-control-allow-origin')).toBeNull();
   const unlinkedBody=await unlinkedCatalog.json();
   expect(unlinkedBody).toMatchObject({ok:true,balance:null,purchaseEnabled:false});
   expect(unlinkedBody.items.map((r:{id:number})=>r.id)).toEqual([15,16,17,18]);
   expect(unlinkedBody.items.every((r:{canAfford:unknown;purchaseAvailable:unknown})=>r.canAfford===null&&r.purchaseAvailable===false)).toBe(true);
   await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
    UPDATE dbo.CutClubMemberAccount SET LinkStatus='ACTIVE',LegacyClientID=210,
      LinkApprovedBy=1,LinkProofType='IN_PERSON_ID',LinkApprovedAtUtc=SYSUTCDATETIME()
    WHERE TenantId=@tenant AND PhoneNormalized='201000000210';`);
   const memberRewards=async()=>{
    const response=await getDynamicRewards(request());
    expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    return (await response.json()).rewards;
   };
   expect(await memberRewards()).toEqual(await rewards());
   expect(await memberRewards()).toMatchObject({promoCreditMinor:7500,coins:null,financiallyEnabled:false});
   // Website wallet: off by switch (null, never an invented zero), then the same unspent ledger figure.
   expect(await loadReferralCreditMinor(tenant,210)).toBeNull();
   process.env.CUT_CLUB_WALLET_REFERRAL_CREDIT_ENABLED='true';
   try{
    expect(await loadReferralCreditMinor(tenant,210)).toBe(7500);
    expect(await loadReferralCreditMinor(foreign,210)).toBe(0);
   }finally{delete process.env.CUT_CLUB_WALLET_REFERRAL_CREDIT_ENABLED;}
   expect((await postDynamicRewards()).status).toBe(403);
   expect((await optionsDynamicRewards()).status).toBe(403);
   expect(await rewards()).toEqual({coins:null,promoCreditMinor:7500,creditEarnedMinor:7500,creditSpentMinor:0,vouchers:[],financiallyEnabled:false});
   await expect(atomic(tx=>readDisposableUnifiedRewards(tx,{tenantId:foreign,clientId:210}))).rejects.toMatchObject({code:'CREDIT_OWNER_NOT_FOUND'});
   expect(await balance()).toEqual({earnedMinor:7500,spentMinor:0,availableMinor:7500});
   await expect(atomic(tx=>readDisposableReferralCredit(tx,{tenantId:foreign,clientId:210}))).rejects.toMatchObject({code:'CREDIT_OWNER_NOT_FOUND'});
   const spend=async(tx:mssql.Transaction,id:number,amountMinor:number,branch=1,storedMinor=amountMinor,overpaidHeader=false)=>{
    return spendDisposableReferralCredit(tx,{...creditOwner,invoiceId:id,amountMinor,lines:[line]},async canonical=>{
     // Only the tampering test deliberately ignores the canonical price.
     const p=storedMinor===amountMinor?canonical:priceReferralCredit([line],{},storedMinor);
     await new mssql.Request(tx).input('id',mssql.Int,id).input('branch',mssql.Int,branch)
       .input('discount',mssql.Decimal(10,2),p.headerDiscountValue).input('total',mssql.Decimal(10,2),p.grandTotal)
       .input('pct',mssql.Decimal(10,2),p.headerDiscountPercent).query(`
       INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
        VALUES(@id,N'مبيعات',210,@branch,200,@discount,@total,0,N'no',@total,@pct);
       INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(@id,N'مبيعات',@total);`);
     if(overpaidHeader)await new mssql.Request(tx).input('id',mssql.Int,id)
       .query("UPDATE dbo.TblinvServHead SET Payment=Payment+1 WHERE invID=@id AND invType=N'مبيعات';");
    });
   };
   await expect(atomic(tx=>spendDisposableReferralCredit(tx,{...creditOwner,invoiceId:7400,amountMinor:3000,lines:[line]}))).rejects.toMatchObject({code:'CREDIT_INVOICE_WRITER_REQUIRED'});
   await expect(atomic(tx=>spend(tx,7401,3000,1,2000))).rejects.toMatchObject({code:'CREDIT_PRICE_MISMATCH'});
   await expect(atomic(tx=>spend(tx,7410,3000,99))).rejects.toMatchObject({code:'CREDIT_PAID_INVOICE_REQUIRED'});
   await expect(atomic(tx=>spend(tx,7411,3000,1,3000,true))).rejects.toMatchObject({code:'CREDIT_PAID_INVOICE_REQUIRED'});
   await expect(atomic(async tx=>{await spend(tx,7402,3000);throw Error('CREDIT_ROLLBACK');})).rejects.toThrow('CREDIT_ROLLBACK');
   expect(await row('SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID IN(7401,7402,7410,7411)')).toEqual({n:0});
   expect(await balance()).toEqual({earnedMinor:7500,spentMinor:0,availableMinor:7500});
   expect(await atomic(tx=>spend(tx,7403,3000))).toEqual({invoiceId:7403,amountMinor:3000,replayed:false});
   const unexpectedWriter=vi.fn(async()=>{throw Error('REPLAY_MUST_NOT_WRITE');});
   expect(await atomic(tx=>spendDisposableReferralCredit(tx,{...creditOwner,invoiceId:7403,amountMinor:3000,lines:[line]},unexpectedWriter))).toEqual({invoiceId:7403,amountMinor:3000,replayed:true});
   expect(unexpectedWriter).not.toHaveBeenCalled();
   await expect(atomic(tx=>spendDisposableReferralCredit(tx,{...creditOwner,invoiceId:7403,amountMinor:1000,lines:[line]}))).rejects.toMatchObject({code:'CREDIT_REPLAY_CONFLICT'});
   expect(await row('SELECT GrandTotal total,DisVal discount FROM dbo.TblinvServHead WHERE invID=7403')).toEqual({total:170,discount:30});
   const spendRace=await Promise.allSettled([atomic(tx=>spend(tx,7404,3000,1)),atomic(tx=>spend(tx,7405,3000,2))]);
   expect(spendRace.filter(x=>x.status==='fulfilled')).toHaveLength(1);
   expect((spendRace.find(x=>x.status==='rejected') as PromiseRejectedResult).reason).toMatchObject({code:'CREDIT_INSUFFICIENT'});
   expect(await balance()).toEqual({earnedMinor:7500,spentMinor:6000,availableMinor:1500});
   expect(await row('SELECT COUNT(*) n FROM dbo.ReferralProgramCreditSpend WHERE ClientID=210')).toEqual({n:2});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID IN(7404,7405)')).toEqual({n:1});
   const restore=async(tx:mssql.Transaction,id:number,forceRollback=false)=>{
    const result=await restoreDisposableReferralCredit(tx,{...creditOwner,invoiceId:id,actorUserId:7});
    await new mssql.Request(tx).input('id',mssql.Int,id).query("DELETE dbo.TblinvServPayment WHERE invID=@id AND invType=N'مبيعات'; DELETE dbo.TblinvServHead WHERE invID=@id AND invType=N'مبيعات';");
    if(forceRollback)throw Error('CREDIT_REFUND_ROLLBACK');
    return result;
   };
   await expect(atomic(tx=>restoreDisposableReferralCredit(tx,{tenantId:foreign,clientId:210,invoiceId:7403,actorUserId:7}))).rejects.toMatchObject({code:'CREDIT_OWNER_NOT_FOUND'});
   await expect(atomic(tx=>restoreDisposableReferralCredit(tx,{tenantId:tenant,clientId:211,invoiceId:7403,actorUserId:7}))).rejects.toMatchObject({code:'CREDIT_SPEND_NOT_FOUND'});
   await expect(atomic(async tx=>{
    await new mssql.Request(tx).query("UPDATE dbo.TblinvServHead SET Payment=Payment+1 WHERE invID=7403 AND invType=N'مبيعات';");
    return restore(tx,7403);
   })).rejects.toMatchObject({code:'CREDIT_REFUND_INVOICE_REQUIRED'});
   await expect(atomic(tx=>restore(tx,7403,true))).rejects.toThrow('CREDIT_REFUND_ROLLBACK');
   expect(await balance()).toEqual({earnedMinor:7500,spentMinor:6000,availableMinor:1500});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID=7403')).toEqual({n:1});
   expect(await row('SELECT COUNT(*) n FROM dbo.ReferralProgramCreditRestoration WHERE InvoiceID=7403')).toEqual({n:0});
   const raceRefund=await Promise.allSettled([atomic(tx=>restore(tx,7403)),atomic(tx=>restore(tx,7403))]);
   expect(raceRefund.filter(x=>x.status==='fulfilled')).toHaveLength(1);
   expect((raceRefund.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<{restoredMinor:number;availableMinor:number}>).value).toEqual({invoiceId:7403,restoredMinor:3000,availableMinor:4500});
   expect((raceRefund.find(x=>x.status==='rejected') as PromiseRejectedResult).reason).toMatchObject({code:'CREDIT_ALREADY_RESTORED'});
   expect(await balance()).toEqual({earnedMinor:7500,spentMinor:3000,availableMinor:4500});
   expect(await rewards()).toMatchObject({promoCreditMinor:4500,creditSpentMinor:3000});
   expect(await memberRewards()).toMatchObject({promoCreditMinor:4500,creditSpentMinor:3000});
   process.env.CUT_CLUB_WALLET_REFERRAL_CREDIT_ENABLED='true';
   try{expect(await loadReferralCreditMinor(tenant,210)).toBe(4500);}finally{delete process.env.CUT_CLUB_WALLET_REFERRAL_CREDIT_ENABLED;}
   expect(await row('SELECT COUNT(*) n FROM dbo.ReferralProgramCreditSpend WHERE ClientID=210')).toEqual({n:2});
   expect(await row('SELECT ActorUserID actor FROM dbo.ReferralProgramCreditRestoration WHERE InvoiceID=7403')).toEqual({actor:7});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID=7403')).toEqual({n:0});
   await expect(atomic(tx=>spendDisposableReferralCredit(tx,{...creditOwner,invoiceId:7403,amountMinor:3000,lines:[line]}))).rejects.toMatchObject({code:'CREDIT_INVOICE_REFUNDED'});
   expect(await atomic(tx=>spend(tx,7406,4500))).toEqual({invoiceId:7406,amountMinor:4500,replayed:false});
   expect(await balance()).toEqual({earnedMinor:7500,spentMinor:7500,availableMinor:0});
   expect(await rewards()).toMatchObject({promoCreditMinor:0,creditEarnedMinor:7500,creditSpentMinor:7500});
   expect(await memberRewards()).toMatchObject({promoCreditMinor:0,creditEarnedMinor:7500,creditSpentMinor:7500});
   await logoutCutClubSession(auth.sessionToken);
   expect((await getDynamicRewards(request())).status).toBe(401);
   expect((await getRewardCatalog(catalogRequest())).status).toBe(401);
   // Consumption and restoration do not rewrite gross program issuance.
   expect(await adminReport(saved.programId)).toEqual(await report());
   // Spending promotional credit must not reset or reduce earned challenge progress.
   expect(await challenge()).toMatchObject({qualifyingCount:3,grossAwarded:7500,complete:true,next:null});


 },30000);
 it('issues a 25% program voucher in the original ledger, redeems once and restores on audited refund path',async()=>{
   const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
   const saved=await saveReferralDraft(tenant,1,{programId:null,expectedVersion:0,name:'Percent reward fixture',rules:{...rules,
    friendDiscountBps:3000,reward:{kind:'PER_REFERRAL',unit:'VOUCHER_BPS',amount:2500}}});
   await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
   const f=await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
    INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES(220,@tenant,'01000000220',N'Voucher owner'),(221,@tenant,'01000000221',N'Voucher referred');
    INSERT dbo.TblReferralCustomerCode(TenantId,ReferrerClientID,Code,ActivatedAtUtc)
      OUTPUT INSERTED.ReferralCodeID VALUES(@tenant,220,N'CUT-1123456789ABCDEF01234567','2026-12-01T10:00:00');
   `);
   const code=Number(f.recordset[0].ReferralCodeID);
   const paid=async(tx:mssql.Transaction,id:number,client:number,bps:number)=>{
    const p=priceReferralAtBasisPoints([line],{},bps);
    await new mssql.Request(tx).input('id',mssql.Int,id).input('client',mssql.Int,client)
     .input('gross',mssql.Decimal(10,2),p.subTotal).input('discount',mssql.Decimal(10,2),p.headerDiscountValue)
     .input('pct',mssql.Decimal(5,2),p.headerDiscountPercent).input('total',mssql.Decimal(10,2),p.grandTotal).query(`
     INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
      VALUES(@id,N'مبيعات',@client,1,@gross,@discount,@total,0,N'no',@total,@pct);
     INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(@id,N'مبيعات',@total);`);
   };
   const issued=await atomic(async tx=>{
    await paid(tx,7501,221,3000);
    const r=await new mssql.Request(tx).input('tenant',mssql.UniqueIdentifier,tenant).input('code',mssql.BigInt,code).query(`
     INSERT dbo.TblReferralVisitClaim(TenantId,ReferralCodeID,ReferrerClientID,ReferredClientID,Status,FirstPaidInvID,FirstPaidInvType,AppliedAtUtc)
      OUTPUT INSERTED.ClaimID VALUES(@tenant,@code,220,221,N'APPLIED',7501,N'مبيعات','2026-12-15T10:00:00');`);
    const claimId=Number(r.recordset[0].ClaimID);
    const allocation=await recordDisposableReferralAllocation(tx,{tenantId:tenant,programId:saved.programId,claimId,lines:[line]});
    return {...allocation,claimId};
   });
   expect(issued).toMatchObject({unit:'VOUCHER_BPS',awardUnits:2500,replayed:false});
   const voucherId=issued.voucherId!;
   expect(voucherId).toBeGreaterThan(0);
   expect(await atomic(tx=>recordDisposableReferralAllocation(tx,{tenantId:tenant,programId:saved.programId,claimId:issued.claimId,lines:[line]}))).toMatchObject({voucherId,replayed:true});
   expect(await listTenantReferralRewardWallet({tenantId:tenant,clientId:220})).toEqual([]);
   const redeem=(tx:mssql.Transaction,invoiceId:number)=>redeemDisposableProgramVoucher(tx,{tenantId:tenant,clientId:220,voucherId,invoiceId,lines:[line]});
   await expect(atomic(async tx=>{await paid(tx,7502,220,2000);await redeem(tx,7502);})).rejects.toMatchObject({code:'PROGRAM_VOUCHER_PRICE_MISMATCH'});
   await expect(atomic(async tx=>{await paid(tx,7503,220,2500);await redeem(tx,7503);throw Error('VOUCHER_ROLLBACK');})).rejects.toThrow('VOUCHER_ROLLBACK');
   expect(await row('SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID IN(7502,7503)')).toEqual({n:0});
   expect(await atomic(async tx=>{await paid(tx,7504,220,2500);return redeem(tx,7504);})).toEqual({voucherId,invoiceId:7504,discountBps:2500});
   expect(await row('SELECT GrandTotal total,Dis pct FROM dbo.TblinvServHead WHERE invID=7504')).toEqual({total:150,pct:25});
   await expect(atomic(async tx=>{await paid(tx,7505,220,2500);await redeem(tx,7505);})).rejects.toMatchObject({code:'PROGRAM_VOUCHER_UNAVAILABLE'});
   expect(await refund(7504)).toMatchObject({voucherId,voucherRestored:true});
   expect(await refund(7501)).toMatchObject({claimId:issued.claimId,rewardPreserved:true});
   const v=(await pool!.request().input('voucher',mssql.BigInt,voucherId).query('SELECT DiscountPercent,Status,UsedInvID FROM dbo.TblReferralDiscountVoucher WHERE VoucherID=@voucher')).recordset[0];
   expect(v).toEqual({DiscountPercent:25,Status:'ACTIVE',UsedInvID:null});
   expect(await atomic(tx=>readDisposableUnifiedRewards(tx,{tenantId:tenant,clientId:220}))).toMatchObject({
    coins:null,promoCreditMinor:0,vouchers:[{voucherId,discountBps:2500,source:'PROGRAM',redemptionEnabled:false}]});
   expect(await atomic(tx=>readDisposableReferralProgramAnalytics(tx,{tenantId:tenant,programId:saved.programId,monthKey:'2026-12'}))).toMatchObject({
     grossClaims:1,appliedClaims:0,reversedClaims:1,reversalRateBps:10000,groups:[
       {unit:'VOUCHER_BPS',voucherAllocations:1,grossRewardMinor:null,grossCoins:null,positiveAwards:1,distinctReferrers:1}]});
   expect(await adminReport(saved.programId)).toMatchObject({grossClaims:1,reversedClaims:1,reversalRateBps:10000,
     groups:[{unit:'VOUCHER_BPS',voucherAllocations:1,grossRewardMinor:null,grossCoins:null}]});
 },30000);
 it('keeps a dynamic 20% voucher out of the legacy wallet and checkout even when percentages match',async()=>{
   const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
   const saved=await saveReferralDraft(tenant,1,{programId:null,expectedVersion:0,name:'Dynamic twenty percent isolation',rules:{...rules,
     friendDiscountBps:3000,reward:{kind:'PER_REFERRAL',unit:'VOUCHER_BPS',amount:2000}}});
   await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
   const f=await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
    INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES(280,@tenant,'01000000280',N'Dynamic twenty owner'),(281,@tenant,'01000000281',N'Dynamic twenty invitee');
    INSERT dbo.TblReferralCustomerCode(TenantId,ReferrerClientID,Code,ActivatedAtUtc)
      OUTPUT INSERTED.ReferralCodeID VALUES(@tenant,280,N'CUT-8123456789ABCDEF01234567','2026-12-01T10:00:00');`);
   const code=Number(f.recordset[0].ReferralCodeID);
   const issued=await atomic(async tx=>{
     await new mssql.Request(tx).query(`
      INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
       VALUES(7801,N'مبيعات',281,1,200,60,140,0,N'no',140,30);
      INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(7801,N'مبيعات',140);`);
     const claim=await new mssql.Request(tx).input('tenant',mssql.UniqueIdentifier,tenant).input('code',mssql.BigInt,code).query(`
       INSERT dbo.TblReferralVisitClaim(TenantId,ReferralCodeID,ReferrerClientID,ReferredClientID,Status,FirstPaidInvID,FirstPaidInvType,AppliedAtUtc)
       OUTPUT INSERTED.ClaimID VALUES(@tenant,@code,280,281,N'APPLIED',7801,N'مبيعات','2026-12-15T10:00:00');`);
     return recordDisposableReferralAllocation(tx,{tenantId:tenant,programId:saved.programId,claimId:Number(claim.recordset[0].ClaimID),lines:[line]});
   });
   const voucherId=issued.voucherId!;
   expect(issued).toMatchObject({unit:'VOUCHER_BPS',awardUnits:2000,replayed:false});
   expect(await listTenantReferralRewardWallet({tenantId:tenant,clientId:280})).toEqual([]);
   await expect(sale({id:7802,client:280,voucher:voucherId})).rejects.toMatchObject({code:'REFERRAL_VOUCHER_UNAVAILABLE'});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID=7802')).toEqual({n:0});
   expect(await atomic(tx=>readDisposableUnifiedRewards(tx,{tenantId:tenant,clientId:280}))).toMatchObject({
     vouchers:[{voucherId,discountBps:2000,source:'PROGRAM',redemptionEnabled:false}]});
   const unchanged=(await pool!.request().input('voucher',mssql.BigInt,voucherId).query('SELECT Status,UsedInvID FROM dbo.TblReferralDiscountVoucher WHERE VoucherID=@voucher')).recordset[0];
   expect(unchanged).toEqual({Status:'ACTIVE',UsedInvID:null});
   await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:1,programVersion:1,action:'PAUSE'});
 },30000);
 it('posts cumulative coin deltas to the existing wallet exactly once, with transactional rollback',async()=>{
   const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
   const saved=await saveReferralDraft(tenant,1,{programId:null,expectedVersion:0,name:'Coin reward fixture',rules:{...rules,
     friendDiscountBps:3000,reward:{kind:'MONTHLY_TIERS',unit:'COINS',tiers:[{count:1,total:20},{count:2,total:45},{count:3,total:75}]}}});
   await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
   const f=await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
    INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES
    (230,@tenant,'01000000230',N'Coins owner'),(231,@tenant,'01000000231',N'Coins 1'),
    (232,@tenant,'01000000232',N'Coins 2'),(233,@tenant,'01000000233',N'Coins 3'),
    (234,@tenant,'01000000234',N'Coins 4'),(235,@tenant,'01000000235',N'Coins rollback'),
    (236,@tenant,'01000000236',N'Coins missing wallet'),(237,@tenant,'01000000237',N'Coins missing owner');
    INSERT dbo.TblClientLoyalty(ClientLoyaltyID,ClientID,PointsBalance,TierID,TotalVisits,LifetimeEarnedPoints)
     VALUES(1230,230,10.25,1,1,50);
    INSERT dbo.TblReferralCustomerCode(TenantId,ReferrerClientID,Code,ActivatedAtUtc)
     OUTPUT INSERTED.ReferralCodeID,INSERTED.ReferrerClientID VALUES(@tenant,230,N'CUT-2123456789ABCDEF01234567','2026-12-01T10:00:00'),
       (@tenant,237,N'CUT-3123456789ABCDEF01234567','2026-12-01T10:00:00');`);
   const codes=new Map<number,number>(f.recordset.map(r=>[Number(r.ReferrerClientID),Number(r.ReferralCodeID)]));
   // The cashier's own-code read: tenant-scoped, activated code only, mobile in wa.me form.
   expect(await readPosOwnReferralCode({tenantId:tenant,clientId:230})).toEqual({status:'ACTIVE',code:'CUT-2123456789ABCDEF01234567',successfulReferrals:0,whatsappTo:'201000000230'});
   expect(await readPosOwnReferralCode({tenantId:tenant,clientId:231})).toEqual({status:'NOT_YET',code:null,successfulReferrals:0,whatsappTo:'201000000231'});
   expect(await readPosOwnReferralCode({tenantId:randomUUID(),clientId:230})).toBeNull();
   const allocate=async(tx:mssql.Transaction,client:number,owner=230)=>{
    const id=7600+client;
    const r=await new mssql.Request(tx).input('tenant',mssql.UniqueIdentifier,tenant).input('code',mssql.BigInt,codes.get(owner))
      .input('client',mssql.Int,client).input('owner',mssql.Int,owner).input('id',mssql.Int,id).query(`
      INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
       VALUES(@id,N'مبيعات',@client,1,200,60,140,0,N'no',140,30);
      INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(@id,N'مبيعات',140);
      INSERT dbo.TblReferralVisitClaim(TenantId,ReferralCodeID,ReferrerClientID,ReferredClientID,Status,FirstPaidInvID,FirstPaidInvType,AppliedAtUtc)
       OUTPUT INSERTED.ClaimID VALUES(@tenant,@code,@owner,@client,N'APPLIED',@id,N'مبيعات','2026-12-15T10:00:00');`);
    const claimId=Number(r.recordset[0].ClaimID);
    return {...await recordDisposableReferralAllocation(tx,{tenantId:tenant,programId:saved.programId,claimId,lines:[line]}),claimId};
   };
   const first=await atomic(tx=>allocate(tx,231));
   expect(first).toMatchObject({awardUnits:20,unit:'COINS',replayed:false});
   expect(first.coinLedgerId).toBeGreaterThan(0);
   expect(await atomic(tx=>recordDisposableReferralAllocation(tx,{tenantId:tenant,programId:saved.programId,claimId:first.claimId,lines:[line]}))).toMatchObject({coinLedgerId:first.coinLedgerId,replayed:true});
   await expect(atomic(async tx=>{await allocate(tx,235);throw Error('COIN_ROLLBACK');})).rejects.toThrow('COIN_ROLLBACK');
   expect(await row('SELECT PointsBalance balance FROM dbo.TblClientLoyalty WHERE ClientID=230')).toEqual({balance:30.25});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=235')).toEqual({n:0});
   expect((await atomic(tx=>allocate(tx,232))).awardUnits).toBe(25);
   expect((await atomic(tx=>allocate(tx,233))).awardUnits).toBe(30);
   expect(await atomic(tx=>allocate(tx,234))).toMatchObject({awardUnits:0,coinLedgerId:null});
   // A referrer with no points wallet gets an empty first-tier wallet with the award (owner decision 2026-12-22).
   await expect(atomic(async tx=>{
    expect((await allocate(tx,236,237)).awardUnits).toBe(20);
    const w=await new mssql.Request(tx).query('SELECT PointsBalance balance,TierID tier,IsActive active FROM dbo.TblClientLoyalty WHERE ClientID=237');
    expect(w.recordset).toEqual([{balance:20,tier:1,active:true}]);
    throw Error('WALLET_ROLLBACK');
   })).rejects.toThrow('WALLET_ROLLBACK');
   expect(await row('SELECT COUNT(*) n FROM dbo.TblClientLoyalty WHERE ClientID=237')).toEqual({n:0});
   // A wallet that exists but was switched off still refuses the award.
   await pool!.request().query('INSERT dbo.TblClientLoyalty(ClientLoyaltyID,ClientID,PointsBalance,TierID,TotalVisits,LifetimeEarnedPoints,IsActive) VALUES(1237,237,0,1,0,0,0)');
   await expect(atomic(tx=>allocate(tx,236,237))).rejects.toMatchObject({code:'COIN_WALLET_UNAVAILABLE'});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=236')).toEqual({n:0});
   expect(await row('SELECT PointsBalance balance,LifetimeEarnedPoints earned FROM dbo.TblClientLoyalty WHERE ClientID=230')).toEqual({balance:85.25,earned:125});
   expect(await atomic(tx=>readDisposableUnifiedRewards(tx,{tenantId:tenant,clientId:230}))).toEqual({
    coins:85.25,promoCreditMinor:0,creditEarnedMinor:0,creditSpentMinor:0,vouchers:[],financiallyEnabled:false});
   expect(await atomic(tx=>readDisposableReferralProgramAnalytics(tx,{tenantId:tenant,programId:saved.programId,monthKey:'2026-12'}))).toMatchObject({
     grossClaims:4,appliedClaims:4,reversedClaims:0,groups:[
       {unit:'COINS',grossClaims:4,positiveAwards:3,distinctReferrers:1,grossCoins:75,grossRewardMinor:null,voucherAllocations:null}]});
   expect(await adminReport(saved.programId)).toMatchObject({grossClaims:4,reversedClaims:0,
     groups:[{unit:'COINS',grossCoins:75,grossRewardMinor:null,voucherAllocations:null}]});
   const movements=(await pool!.request().query("SELECT PointsDelta,PointsBefore,PointsAfter FROM dbo.TblLoyaltyPointLedger WHERE ClientID=230 AND MovementType='REFERRAL_BONUS' ORDER BY LedgerID")).recordset;
   expect(movements).toEqual([{PointsDelta:20,PointsBefore:10.25,PointsAfter:30.25},{PointsDelta:25,PointsBefore:30.25,PointsAfter:55.25},{PointsDelta:30,PointsBefore:55.25,PointsAfter:85.25}]);
   expect(await row('SELECT COUNT(*) n FROM dbo.TblReferralDiscountVoucher WHERE ReferrerClientID=230')).toEqual({n:0});
   // Actual member session + public catalog route on the guarded localhost SQL.
   // The provider mock is only the external OTP delivery/verification boundary.
   vi.stubEnv('CUT_CLUB_MEMBER_WALLET_ENABLED','true');
   vi.stubEnv('CUT_CLUB_AUTH_TENANT_ID',tenant);
   vi.stubEnv('CUT_CLUB_AUTH_TENANT_CODE','CASHER_BOOT');
   const key=randomUUID()+randomUUID();
   vi.stubEnv('CUT_CLUB_BFF_SHARED_KEY',key);
   otpProvider.send.mockResolvedValue({challengeId:randomUUID(),status:'SENT',
    expiresAtUtc:new Date(Date.now()+240000).toISOString(),resendAfterSec:60,idempotentReplay:false});
   otpProvider.verify.mockImplementation(async (p:{phone:string;purpose:string})=>({
    verified:true,phoneNormalized:p.phone,purpose:p.purpose}));
   const issued=await startCutClubOtp('01000000230','LOGIN');
   const auth=await verifyCutClubOtp(issued.pendingToken,'123456');
   const req=()=>new NextRequest('http://localhost/api/public/cut-club/rewards?clientId=70&tenantId='+foreign,
    {headers:{authorization:'Bearer '+key,'x-cut-club-session':auth.sessionToken}});
   const beforeLink=await getRewardCatalog(req());
   expect(beforeLink.status).toBe(200);
   expect(await beforeLink.json()).toMatchObject({ok:true,balance:null,purchaseEnabled:false});
   await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
    UPDATE dbo.CutClubMemberAccount SET LinkStatus='ACTIVE',LegacyClientID=230,
      LinkApprovedBy=1,LinkProofType='IN_PERSON_ID',LinkApprovedAtUtc=SYSUTCDATETIME()
    WHERE TenantId=@tenant AND PhoneNormalized='201000000230';`);
   const catalog=await getRewardCatalog(req());
   expect(catalog.status).toBe(200);
   expect(catalog.headers.get('cache-control')).toContain('no-store');
   expect(catalog.headers.get('access-control-allow-origin')).toBeNull();
   const body=await catalog.json();
   expect(body).toMatchObject({ok:true,balance:85.25,purchaseEnabled:false,items:[
    {id:15,serviceId:null,serviceMappingReady:false,canAfford:true,purchaseAvailable:false},
    {id:16,serviceId:null,serviceMappingReady:false,canAfford:true,purchaseAvailable:false},
    {id:17,serviceId:11,serviceMappingReady:true,canAfford:true,stockState:'available',purchaseAvailable:false},
    {id:18,serviceId:9,serviceMappingReady:true,canAfford:false,stockState:'out_of_stock',purchaseAvailable:false},
   ]});
   expect((await postRewardCatalog()).status).toBe(403);
   expect((await optionsRewardCatalog()).status).toBe(403);
   expect(await row('SELECT PointsBalance balance,LifetimeEarnedPoints earned FROM dbo.TblClientLoyalty WHERE ClientID=230')).toEqual({balance:85.25,earned:125});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblLoyaltyPointLedger WHERE ClientID=230')).toEqual({n:3});
   await logoutCutClubSession(auth.sessionToken);
   expect((await getRewardCatalog(req())).status).toBe(401);
 },30000);
 it('derives current segments from tenant-owned settled invoices, loyalty and verified links',async()=>{
   await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
    INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES(240,@tenant,'01000000240',N'Segment owner'),(241,@tenant,'01000000241',N'Segment new');
    INSERT dbo.TblClientLoyalty(ClientLoyaltyID,ClientID,PointsBalance,TierID,TotalVisits) VALUES(1240,240,10,1,99);
    INSERT dbo.CutClubMemberAccount(TenantId,PhoneNormalized,LegacyClientID,LinkStatus,LinkApprovedBy,LinkApprovedAtUtc,LinkProofType)
     VALUES(@tenant,'201000000240',240,'ACTIVE',1,SYSUTCDATETIME(),'IN_PERSON_ID');
    INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
     VALUES(8001,N'مبيعات',240,1,200,0,200,0,N'no',200,0),
     (8002,N'مبيعات',240,2,150,0,150,0,N'no',150,0),
     (8003,N'مبيعات',240,1,100,0,100,0,N'no',100,0),
     (8004,N'مبيعات',240,99,500,0,500,0,N'no',500,0),
     (8005,N'مبيعات',240,1,100,0,100,0,N'yes',100,0);
    INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(8001,N'مبيعات',200),(8002,N'مبيعات',150),
     (8003,N'مبيعات',50),(8004,N'مبيعات',500),(8005,N'مبيعات',100);`);
   const keys=['PAID_CUSTOMER','NO_PAID_VISITS','LOYALTY_ACTIVE','CUT_CLUB_LINKED','VISITS_AT_LEAST_2','VISITS_AT_LEAST_3','SPEND_MINOR_AT_LEAST_35000','SPEND_MINOR_AT_LEAST_35001'];
   const owner=await atomic(tx=>readDisposableCustomerSegments(tx,{tenantId:tenant,clientId:240,keys}));
   expect(owner).toEqual({facts:{paidInvoiceCount:2,paidSpendMinor:35000,loyaltyActive:true,cutClubLinked:true},
    segments:['PAID_CUSTOMER','LOYALTY_ACTIVE','CUT_CLUB_LINKED','VISITS_AT_LEAST_2','SPEND_MINOR_AT_LEAST_35000']});
   const newcomer=await atomic(tx=>readDisposableCustomerSegments(tx,{tenantId:tenant,clientId:241,keys}));
   expect(newcomer.segments).toEqual(['NO_PAID_VISITS']);
   expect((await atomic(tx=>readDisposableCustomerSegments(tx,{tenantId:tenant,clientId:240,keys,excludeInvoiceId:8002}))).facts.paidSpendMinor).toBe(20000);
   await expect(atomic(tx=>readDisposableCustomerSegments(tx,{tenantId:foreign,clientId:240,keys}))).rejects.toMatchObject({code:'SEGMENT_OWNER_NOT_FOUND'});
   const p={...permanentReferralPreset(tenant),referrerSegments:['VISITS_AT_LEAST_2'],inviteeSegments:['NO_PAID_VISITS']};
   expect(selectReferralProgram([p],{tenantId:tenant,occurredAtUtc:'2026-12-15T10:00:00Z',referrerId:240,inviteeId:241,referrerHasPaidVisit:true,inviteeHasPaidVisit:false,inviteeDaysSinceLastPaidVisit:null,codeActive:true,alreadyClaimed:false,branchId:1,serviceIds:[9],invoiceMinor:20000,referrerSegments:owner.segments,inviteeSegments:newcomer.segments})?.programId).toBe(p.programId);
   const {tenantId,programId,version,enabled,...rules}=p;
   const saved=await saveReferralDraft(tenant,1,{programId:null,expectedVersion:0,name:'Unsupported segment draft',rules:{...rules,referrerSegments:['VIP_UNDEFINED']}});
   await expect(changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:0,programVersion:1,action:'APPROVE'})).rejects.toMatchObject({code:'UNSUPPORTED_REFERRAL_SEGMENT'});
   const approved=await saveReferralDraft(tenant,1,{programId:saved.programId,expectedVersion:1,name:'Supported segments',rules});
   expect(await changeProgramLifecycle(tenant,1,{programId:approved.programId,expectedRevision:0,programVersion:2,action:'APPROVE'})).toMatchObject({event:{programVersion:2,state:'APPROVED'},financiallyEnabled:false});
   await pool!.request().query("UPDATE dbo.TblClient SET Mobile='01000000940' WHERE ClientID=240");
   expect((await atomic(tx=>readDisposableCustomerSegments(tx,{tenantId:tenant,clientId:240,keys}))).segments).not.toContain('CUT_CLUB_LINKED');
 },30000);
 it('selects the highest eligible approved program from actual customer and budget facts without writing a claim',async()=>{
   await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
    INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES(250,@tenant,'01000000250',N'Selection owner'),(251,@tenant,'01000000251',N'Selection invitee');
    INSERT dbo.TblReferralCustomerCode(TenantId,ReferrerClientID,Code,ActivatedAtUtc)
     VALUES(@tenant,250,N'CUT-4123456789ABCDEF01234567',SYSUTCDATETIME());
    INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
     VALUES(8101,N'مبيعات',250,1,200,0,200,0,N'no',200,0);
    INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(8101,N'مبيعات',200);`);
   const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
   const create=async(name:string,over:Partial<typeof rules>)=>{
    const saved=await saveReferralDraft(tenant,1,{programId:null,expectedVersion:0,name,rules:{...rules,...over}});
    await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
    return saved;
   };
   const lower=await create('Selection lower',{priority:99990,friendDiscountBps:1500});
   const top=await create('Selection winner',{priority:99995,friendDiscountBps:3000,
    referrerSegments:['SPEND_MINOR_AT_LEAST_20000'],inviteeSegments:['NO_PAID_VISITS']});
   await create('Selection branch mismatch',{priority:99999,branchIds:[2]});
   await create('Selection scheduled',{priority:100000,startsAtUtc:'2099-01-01T00:00:00Z'});
   const preview=()=>atomic(tx=>previewDisposableReferralProgram(tx,{tenantId:tenant,clientId:251,branchId:1,code:'CUT-4123456789ABCDEF01234567',lines:[line]}));
   expect(await preview()).toMatchObject({kind:'MATCH',programId:top.programId,version:1,lifecycleRevision:1,
    financiallyEnabled:false,friendDiscountBps:3000,pricing:{grandTotal:140},reward:{additionalAward:2000}});
   // The existing synthetic retail row has a valid price and belongs to this
   // tenant, but cannot count as a service even for an all-services program.
   for(const lines of [[{proId:22,sPrice:100,qty:1,bonus:0}],[line,{proId:22,sPrice:100,qty:1,bonus:0}]]){
    await expect(atomic(tx=>previewDisposableReferralProgram(tx,{tenantId:tenant,clientId:251,branchId:1,code:'CUT-4123456789ABCDEF01234567',lines}))).rejects.toMatchObject({code:'REFERRAL_DISCOUNT_CONFLICT'});
   }
   expect(await preview()).toMatchObject({kind:'MATCH',programId:top.programId,pricing:{grandTotal:140}});
   const newer=await saveReferralDraft(tenant,1,{programId:top.programId,expectedVersion:1,name:'Unsaved approval selection',rules:{...rules,priority:99995,friendDiscountBps:9000}});
   expect(await preview()).toMatchObject({programId:top.programId,version:1,friendDiscountBps:3000});
   expect(newer.version).toBe(2);
   const exhausted=await create('Selection cap reached',{priority:99998,limits:{maxProgramClaims:0,maxReferrerMonthClaims:null,maxProgramRewardUnits:null,maxReferrerMonthRewardUnits:null}});
   expect(await preview()).toMatchObject({kind:'BLOCKED',programId:exhausted.programId,reason:'PROGRAM_CLAIM_LIMIT'});
   await changeProgramLifecycle(tenant,1,{programId:exhausted.programId,expectedRevision:1,programVersion:1,action:'PAUSE'});
   expect(await preview()).toMatchObject({kind:'MATCH',programId:top.programId});
   await changeProgramLifecycle(tenant,1,{programId:top.programId,expectedRevision:1,programVersion:1,action:'PAUSE'});
   expect(await preview()).toMatchObject({kind:'MATCH',programId:lower.programId,pricing:{grandTotal:170}});
   await expect(atomic(tx=>previewDisposableReferralProgram(tx,{tenantId:foreign,clientId:251,branchId:1,code:'CUT-4123456789ABCDEF01234567',lines:[line]}))).rejects.toMatchObject({code:'SELECTION_NOT_ELIGIBLE'});
   await expect(atomic(tx=>previewDisposableReferralProgram(tx,{tenantId:tenant,clientId:250,branchId:1,code:'CUT-4123456789ABCDEF01234567',lines:[line]}))).rejects.toMatchObject({code:'SELECTION_NOT_ELIGIBLE'});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=251')).toEqual({n:0});
   expect(await row('SELECT COUNT(*) n FROM dbo.ReferralProgramAllocation WHERE ReferrerClientID=250')).toEqual({n:0});
 },30000);
 it('atomically selects, reserves, prices and issues one reward with POS replay and concurrent budget rejection',async()=>{
   await pool!.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
    INSERT dbo.TblClient(ClientID,TenantId,Mobile,Name) VALUES(260,@tenant,'01000000260',N'Dynamic owner'),(261,@tenant,'01000000261',N'Dynamic first'),
     (262,@tenant,'01000000262',N'Dynamic second'),(263,@tenant,'01000000263',N'Dynamic rollback');
    INSERT dbo.TblReferralCustomerCode(TenantId,ReferrerClientID,Code,ActivatedAtUtc)
     VALUES(@tenant,260,N'CUT-5123456789ABCDEF01234567',SYSUTCDATETIME());
    INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
     VALUES(8200,N'مبيعات',260,1,200,0,200,0,N'no',200,0);
    INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(8200,N'مبيعات',200);`);
   const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
   const saved=await saveReferralDraft(tenant,1,{programId:null,expectedVersion:0,name:'Atomic dynamic selection',rules:{...rules,
    priority:100000,friendDiscountBps:3500,referrerSegments:['SPEND_MINOR_AT_LEAST_20000'],inviteeSegments:['NO_PAID_VISITS'],
    reward:{kind:'PER_REFERRAL',unit:'VOUCHER_BPS',amount:2500},limits:{maxProgramClaims:1,maxReferrerMonthClaims:null,maxProgramRewardUnits:null,maxReferrerMonthRewardUnits:null}}});
   await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
   const base=(clientId:number,branchId=1)=>({tenantId:tenant,clientId,branchId,code:'CUT-5123456789ABCDEF01234567',lines:[line]});
   const quote=async(clientId:number,branchId=1)=>{
    const selected=await atomic(tx=>previewDisposableReferralProgram(tx,base(clientId,branchId)));
    if(selected.kind!=='MATCH')throw Error('EXPECTED_QUOTE');
    expect(selected.programId).toBe(saved.programId);
    return disposableReferralQuote(selected);
   };
   const stale=await quote(263);
   await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:1,programVersion:1,action:'PAUSE'});
   await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:2,programVersion:1,action:'RESUME'});
   const request=async(clientId:number,invoiceId:number,branchId=1)=>({...base(clientId,branchId),invoiceId,requestId:randomUUID(),actorUserId:1,expected:await quote(clientId,branchId)});
   const execute=async(input:Awaited<ReturnType<typeof request>>,underpay=false,forceRollback=false)=>{
    return atomic(async tx=>{
     const result=await executeDisposableDynamicReferralSale(tx,input,async p=>{
      await new mssql.Request(tx).input('id',mssql.Int,input.invoiceId).input('client',mssql.Int,input.clientId).input('branch',mssql.Int,input.branchId)
       .input('gross',mssql.Decimal(10,2),p.subTotal).input('discount',mssql.Decimal(10,2),p.headerDiscountValue)
       .input('pct',mssql.Decimal(10,2),p.headerDiscountPercent).input('paid',mssql.Decimal(10,2),p.grandTotal)
       .input('actual',mssql.Decimal(10,2),underpay?p.grandTotal-1:p.grandTotal).query(`
       INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
        VALUES(@id,N'مبيعات',@client,@branch,@gross,@discount,@paid,0,N'no',@paid,@pct);
       INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(@id,N'مبيعات',@actual);`);
     });
     if(forceRollback)throw Error('DYNAMIC_SALE_ROLLBACK');
     return result;
    });
   };
   const failed=await request(263,8203);
   await expect(execute({...failed,expected:stale})).rejects.toMatchObject({code:'DYNAMIC_QUOTE_CHANGED'});
   await expect(execute(failed,true)).rejects.toMatchObject({code:'ALLOCATION_PAID_CLAIM_REQUIRED'});
   await expect(execute(failed,false,true)).rejects.toThrow('DYNAMIC_SALE_ROLLBACK');
   expect(await row('SELECT COUNT(*) n FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=263')).toEqual({n:0});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID=8203')).toEqual({n:0});
   const first=await request(261,8201,1),second=await request(262,8202,2);
   const race=await Promise.allSettled([execute(first),execute(second)]);
   expect(race.filter(r=>r.status==='fulfilled')).toHaveLength(1);
   expect((race.find(r=>r.status==='rejected') as PromiseRejectedResult).reason).toMatchObject({code:'PROGRAM_CLAIM_LIMIT'});
   const winner=race[0].status==='fulfilled'?first:second;
   expect(await execute(winner)).toEqual({invoiceId:winner.invoiceId,replayed:true});
   await expect(execute({...winner,expected:{...winner.expected,friendDiscountBps:100}})).rejects.toMatchObject({code:'IDEMPOTENCY_CONFLICT'});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblReferralVisitClaim WHERE ReferrerClientID=260')).toEqual({n:1});
   expect(await row('SELECT COUNT(*) n FROM dbo.ReferralProgramAllocation WHERE ReferrerClientID=260 AND ProgramVersion=1 AND LifecycleRevision=3 AND AwardUnits=2500')).toEqual({n:1});
   expect(await row("SELECT COUNT(*) n FROM dbo.TblReferralDiscountVoucher WHERE ReferrerClientID=260 AND DiscountPercent=25 AND Status=N'ACTIVE'")).toEqual({n:1});
   expect(await row('SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID IN(8201,8202) AND GrandTotal=130 AND DisVal=70')).toEqual({n:1});
   // Now exercise the SAME shared POS transaction boundary used by both
   // authoritative invoice writers, with the real guarded CI admission and
   // preflight used by POST /api/sales. The invoice/payment rows are fixtures.
   await changeProgramLifecycle(tenant,1,{programId:saved.programId,expectedRevision:3,programVersion:1,action:'PAUSE'});
   const next=await saveReferralDraft(tenant,1,{programId:null,expectedVersion:0,name:'Isolated POS award checkout',rules:{...rules,
    priority:100000,friendDiscountBps:4000,reward:{kind:'PER_REFERRAL',unit:'VOUCHER_BPS',amount:3000}}});
   await changeProgramLifecycle(tenant,1,{programId:next.programId,expectedRevision:0,programVersion:1,action:'APPROVE'});
   const cart=base(263);
   const selected=await atomic(tx=>previewDisposableReferralProgram(tx,cart));
   if(selected.kind!=='MATCH'||selected.programId!==next.programId)throw Error('EXPECTED_ISOLATED_POS_QUOTE');
   const expected=disposableReferralQuote(selected);
   expect(disposableDynamicCheckoutEnabled()).toBe(false);
   await expect(readDisposableDynamicCheckoutPricing(cart,expected)).rejects.toMatchObject({code:'REFERRALS_DISABLED'});
   const oldFlag=process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT;
   process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT='1';
   try{
    expect(disposableDynamicCheckoutEnabled()).toBe(true);
    await expect(readDisposableDynamicCheckoutPricing(cart,{...expected,awardUnits:1})).rejects.toMatchObject({code:'DYNAMIC_QUOTE_CHANGED'});
    const computed=await readDisposableDynamicCheckoutPricing(cart,expected);
    expect(computed).toMatchObject({subTotal:200,headerDiscountPercent:40,grandTotal:120});
    const id=8204;
    const intent=createSaleIdempotencyIntent({tenantId:tenant,userId:1,branchId:1,rawRequestId:randomUUID(),
      payload:{clientId:263,code:cart.code,dynamicReferralQuote:expected}})!;
    const post=async(underpay=false)=>atomic(async tx=>{
      const reservation=await reserveSaleRequest(tx,intent);
      if(reservation?.kind==='replay')return reservation.result.invID;
      await enrollDisposableDynamicAwardTransaction(tx);
      // CI award enrollment must not authorize credit/voucher spend paths.
      await expect(assertRollbackReferralWriterTransaction(tx)).rejects.toMatchObject({code:'REFERRALS_DISABLED'});
      const prep=await preparePosReferral(tx,{tenantId:tenant,clientId:263,branchId:1,referralCode:cart.code,
        dynamicReferralQuote:expected,items:[line],computed,activeAllocations:[{paymentMethodId:1,amount:120}],
        headerPaymentMethodId:1,isSplitPayment:false});
      await new mssql.Request(tx).input('payment',mssql.Decimal(10,2),underpay?119:120).query(`
       INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID,SubTotal,DisVal,GrandTotal,PayDue,isActive,Payment,Dis)
        VALUES(8204,N'مبيعات',263,1,200,80,120,0,N'no',120,40);
       INSERT dbo.TblinvServPayment(invID,invType,PayValue) VALUES(8204,N'مبيعات',@payment);`);
      await finalizePosReferral(tx,prep,{invID:id,invType:'مبيعات',expectedGrandTotal:120});
      await completeSaleRequest(tx,reservation,{invID:id,invType:'مبيعات'});
      return id;
    });
    await expect(post(true)).rejects.toMatchObject({code:'ALLOCATION_PAID_CLAIM_REQUIRED'});
    expect(await row('SELECT COUNT(*) n FROM dbo.TblinvServHead WHERE invID=8204')).toEqual({n:0});
    expect(await row('SELECT COUNT(*) n FROM dbo.TblReferralVisitClaim WHERE ReferredClientID=263')).toEqual({n:0});
    expect(await post()).toBe(id);
    expect(await post()).toBe(id);
    expect(await row('SELECT COUNT(*) n FROM dbo.ReferralProgramAllocation WHERE InvoiceID=8204 AND AwardUnits=3000')).toEqual({n:1});
    const claimId=Number((await row('SELECT ClaimID FROM dbo.ReferralProgramAllocation WHERE InvoiceID=8204')).ClaimID);
    const binding={version:expected.version,lifecycleRevision:expected.lifecycleRevision,branchId:1,invoiceId:id,inviteeId:263,
      unit:expected.unit,awardUnits:expected.awardUnits,monthKey:expected.monthKey};
    const replayAllocation=(b:typeof binding)=>atomic(async tx=>{
      await enrollDisposableDynamicAwardTransaction(tx);
      return recordRollbackWriterReferralAllocation(tx,{tenantId:tenant,programId:next.programId,claimId,lines:[line],binding:b});
    });
    expect(await replayAllocation(binding)).toMatchObject({replayed:true,awardUnits:3000,invoiceId:id});
    for(const altered of [
      {...binding,version:binding.version+1},{...binding,lifecycleRevision:binding.lifecycleRevision+1},
      {...binding,branchId:2},{...binding,invoiceId:id+1},{...binding,inviteeId:264},
      {...binding,awardUnits:2999},{...binding,monthKey:'2000-01'},
    ])await expect(replayAllocation(altered)).rejects.toMatchObject({code:'ALLOCATION_SELECTION_CHANGED'});
    expect(await row('SELECT COUNT(*) n FROM dbo.ReferralProgramAllocation WHERE InvoiceID=8204')).toEqual({n:1});

    expect(await refund(id)).toMatchObject({rewardPreserved:true});
   }finally{
    if(oldFlag===undefined)delete process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT;
    else process.env.REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT=oldFlag;
   }
 },30000);
});
