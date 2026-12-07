import {beforeAll,afterAll,describe,it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import mssql from 'mssql';
vi.mock('server-only',()=>({}));
let pool:mssql.ConnectionPool|null=null;
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default,getPool:async()=>{if(!pool)throw Error('POOL_REQUIRED');return pool;}}));
import {preparePosReferral,finalizePosReferral} from '@/lib/referrals/posReferralTransaction';
import {priceFirstVisitReferral,priceReferralRewardVoucher} from '@/lib/referrals/referralCheckoutPolicy';
import {computeInvoiceItemsTotals} from '@/lib/sales/service-line-totals';
import {reserveSaleRequest,completeSaleRequest,createSaleIdempotencyIntent,lookupCommittedSaleReplay} from '@/lib/sales/saleRequestIdempotency.service';
import {reverseReferralInvoiceOnFullRefund,getReferralRefundAuditSnapshot} from '@/lib/referrals/referralInvoiceRefund.service';
import {assertReferralInvoiceNotMutated} from '@/lib/referrals/referralInvoiceMutationGuard';
import {listTenantReferralRewardWallet} from '@/lib/referrals/referralRewardWallet.service';
import {getTenantReferralAdminDashboard} from '@/lib/referrals/referralAdminDashboard.service';
import {listReferralDrafts,saveReferralDraft,listReferralDraftScope} from '@/lib/referrals/programDraftRepository';
import {permanentReferralPreset} from '@/lib/referrals/programRules';
import {readProgramLifecycle,changeProgramLifecycle} from '@/lib/referrals/programLifecycleRepository';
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
  for(const k of ['POS_REFERRAL_CHECKOUT_ENABLED','POS_REFERRAL_REDEEM_ENABLED','POS_REFERRAL_REVERSAL_ENABLED','POS_SALE_IDEMPOTENCY_ENABLED','POS_REFERRAL_ADMIN_ENABLED'])vi.stubEnv(k,'true');
 });
 afterAll(async()=>{vi.unstubAllEnvs();await pool?.close();pool=null;});
 it('persists immutable draft versions, tenant-owned scopes, conflict protection and audit on disposable SQL',async()=>{
   const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset(tenant);
   const input={programId:null,expectedVersion:0,name:'Monthly draft',rules:{...rules,branchIds:[1],serviceIds:[9]}};
   const scope=await listReferralDraftScope(tenant);
   expect(scope.branches.map(r=>r.id)).toEqual([1,2]);
   expect(scope.services.map(r=>r.id)).toContain(9);
   expect(scope.services.map(r=>r.id)).not.toContain(199);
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
});
