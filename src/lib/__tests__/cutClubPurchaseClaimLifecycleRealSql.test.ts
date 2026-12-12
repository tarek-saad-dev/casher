import {beforeAll,afterAll,beforeEach,describe,expect,it,vi} from 'vitest';
import sql from 'mssql';
import {NextRequest} from 'next/server';
const enabled=process.env.CI==='true'&&process.env.CUT_CLUB_REWARD_EPHEMERAL_SQL==='1'&&
  process.env.CUT_CLUB_REWARD_EPHEMERAL_HOST==='127.0.0.1'&&!process.env.DB_SERVER&&!process.env.CLOUD_DB_SERVER;
vi.mock('server-only',()=>({}));
// Exercise the real BFF key and member-session resolver against the disposable
// SQL session rows. Only the database connection is replaced with the local pool.
const fixtureBffKey='disposable-bff-only-financial-lifecycle-test';
vi.mock('@/lib/db',async()=>({getPool:async()=>pool,sql:(await import('mssql')).default}));
import {GET as catalogGet} from '@/app/api/public/cut-club/rewards/route';
import {GET as intentGet,POST as intentPost} from '@/app/api/public/cut-club/rewards/intent/route';
import {POST as purchasePost} from '@/app/api/public/cut-club/rewards/purchase/route';
import {GET as historyGet} from '@/app/api/public/cut-club/rewards/purchases/route';
import {GET as voucherGet} from '@/app/api/public/cut-club/rewards/voucher/route';
import {InvoiceAllocatorBusyError,retrySqlDeadlock} from '../sales/sqlDeadlockRetry';
import {purchaseRewardWithVerifiedSession} from '../cut-club/stagingRewardSettlement';
import {stageRewardPoolReady,createStageSqlRewardPurchasePort,readStageRewardEligibility,manageStageRewardIntent,revealStageRewardVoucher} from '../cut-club/stagingRewardSqlPort';
import {stageVoucherOnNewSale,denyEditOfStagingClaimedSale,reverseStagingClaimBeforeSaleDeletion} from '../cut-club/stagingInvoiceClaim';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const key='CUT_CLUB_LIFECYCLE_20261127_A';
let pool:sql.ConnectionPool;
const accountId='11111111-1111-4111-8111-111111111111';
const scope={tenantId:tenant,customerId:7,branchId:1,accountId};
const token='A'.repeat(43);
const buy=(requestKey=key,requirePreparedIntent=false)=>purchaseRewardWithVerifiedSession({
  enabled:true,trustedTenantId:tenant,trustedBranchId:1,cookieToken:'A'.repeat(43),
  nowSeconds:Math.floor(Date.now()/1000),itemId:15,idempotencyKey:requestKey,expectedCoins:200,requirePreparedIntent,
  stageReady:()=>stageRewardPoolReady(pool),
  verifyOwnedCustomerAndBranch:async owner=>{
    const r=await pool.request().input('tenant',sql.UniqueIdentifier,owner.tenantId)
      .input('client',sql.Int,owner.customerId).input('branch',sql.Int,owner.branchId)
      .query<{C:number}>(`SELECT COUNT(*) AS C FROM dbo.TblClient c CROSS JOIN dbo.TblBranch b
        WHERE c.ClientID=@client AND c.TenantId=@tenant AND b.BranchID=@branch AND b.BranchID=1`);
    return r.recordset[0].C===1;
  },
  port:createStageSqlRewardPurchasePort(pool),
});
async function snapshot(){
  return (await pool.request().query(`SELECT
    (SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=7) AS Coins,
    (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=15) AS Stock,
    (SELECT COUNT(*) FROM dbo.TblClientInventory) AS Vouchers,
    (SELECT TOP(1) Status FROM dbo.TblClientInventory) AS VoucherStatus,
    (SELECT TOP(1) UsedInvID FROM dbo.TblClientInventory) AS UsedInvID,
    (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger) AS LedgerRows,
    (SELECT SUM(PointsDelta) FROM dbo.TblLoyaltyPointLedger) AS LedgerDelta,
    (SELECT COUNT(*) FROM dbo.CutClubRewardCommand) AS Commands,
    (SELECT COUNT(*) FROM dbo.CutClubVoucherInvoiceClaim WHERE Status=N'APPLIED') AS Applied,
    (SELECT COUNT(*) FROM dbo.CutClubVoucherInvoiceClaim WHERE Status=N'REVERSED') AS Reversed,
    (SELECT COUNT(*) FROM dbo.TblInventoryUsageLog) AS UsageRows,
    (SELECT COUNT(*) FROM dbo.TblinvServHead) AS Invoices,
    (SELECT COUNT(*) FROM dbo.TblinvServDetail) AS Lines`)).recordset[0];
}
async function sell(code:string,id:number,client=7,failAfter=false){
  const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    await new sql.Request(tx).input('id',sql.Int,id).input('client',sql.Int,client).query(`
      INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID) VALUES(@id,N'مبيعات',@client,1);
      INSERT dbo.TblinvServDetail(invID,invType,ProID,SPrice,SPriceAfterDis,Qty) VALUES(@id,N'مبيعات',39,200,0,1);`);
    if(!await stageVoucherOnNewSale(tx,{trustedTenantId:tenant,trustedBranchId:1,trustedClientId:client,invoiceId:id,voucherCode:code}))throw Error('CLAIM_MISSING');
    if(failAfter)throw Error('SIMULATED_LATE_SALE_FAILURE');
    await tx.commit();
  }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
async function cancel(id:number,failAfter=false){
  const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    await expect(denyEditOfStagingClaimedSale(tx,id)).rejects.toThrow('CUT_CLUB_CLAIMED_INVOICE_REQUIRES_CANCEL_REISSUE');
    if(!await reverseStagingClaimBeforeSaleDeletion(tx,{trustedTenantId:tenant,trustedBranchId:1,invoiceId:id}))throw Error('REVERSAL_MISSING');
    await new sql.Request(tx).input('id',sql.Int,id).query(`
      DELETE dbo.TblinvServDetail WHERE invID=@id;
      DELETE dbo.TblinvServHead WHERE invID=@id;`);
    if(failAfter)throw Error('SIMULATED_LATE_DELETE_FAILURE');
    await tx.commit();
  }catch(e){await tx.rollback().catch(()=>{});throw e;}
}
const paid={Coins:300,Stock:0,Vouchers:1,LedgerRows:1,LedgerDelta:-200,Commands:1};
describe.skipIf(!enabled)('CUT CLUB purchase -> invoice -> cancellation -> reuse (disposable SQL)',()=>{
  beforeAll(async()=>{
    const password=process.env.CUT_CLUB_REWARD_EPHEMERAL_AGENT_PASSWORD;
    if(!password)throw Error('MISSING_EPHEMERAL_LOGIN');
    pool=await new sql.ConnectionPool({server:'127.0.0.1',port:1433,database:'last132_agent',
      user:'drvo_agent',password,options:{encrypt:false,trustServerCertificate:true},
      pool:{max:12,min:0,idleTimeoutMillis:5000}}).connect();
    if(!await stageRewardPoolReady(pool))throw Error('WRONG_DB');
    process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED='true';
    process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED='true';
    process.env.POS_SALE_IDEMPOTENCY_ENABLED='true';
    process.env.CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED='true';
    process.env.CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON=JSON.stringify([tenant+':1']);
    process.env.CUT_CLUB_STAGING_REWARD_APPROVED_BRANCHES_JSON=JSON.stringify([tenant+':1']);
    process.env.CUT_CLUB_STAGING_REWARD_BRANCH_ID='1';
    process.env.CUT_CLUB_AUTH_TENANT_CODE='CASHER_BOOT';
    process.env.CUT_CLUB_AUTH_TENANT_ID=tenant;
    process.env.CUT_CLUB_MEMBER_WALLET_ENABLED='true';
    process.env.CUT_CLUB_BFF_SHARED_KEY=fixtureBffKey;
  });
  afterAll(async()=>{await pool?.close();});
  beforeEach(async()=>{
    await pool.request().query(`
      DELETE dbo.TblInventoryUsageLog; DELETE dbo.CutClubVoucherInvoiceClaim;
      DELETE dbo.TblinvServDetail; DELETE dbo.TblinvServHead;
      DELETE dbo.CutClubRewardIntent; DELETE dbo.CutClubRewardCommand; DELETE dbo.TblClientInventory; DELETE dbo.TblLoyaltyPointLedger;
      UPDATE dbo.CutClubMemberAccount SET AccessStatus='ENABLED',LinkStatus='ACTIVE',LegacyClientID=7;
      UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=NULL,ExpiresAtUtc=DATEADD(MINUTE,10,SYSUTCDATETIME());
      UPDATE dbo.TblClient SET Mobile='01000000000' WHERE ClientID=7;
      UPDATE dbo.TblClientLoyalty SET PointsBalance=500 WHERE ClientID=7;
      UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=1,ServiceID=39 WHERE ItemID=15;`);
  });
  it('real SQL allocator contention rolls back before retry and commits one financial change',async()=>{
    // Use the actual allocator, not the mocked db pool. Only this disposable
    // CI SQL Server is reachable through the already verified pool.
    const {allocateInvID}=await vi.importActual<typeof import('../db')>('../db');
    const holder=new sql.Transaction(pool);
    await holder.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    let released=false,attempts=0;
    try{
      const held=await new sql.Request(holder)
        .input('resource',sql.NVarChar(255),'SqlAllocator:TblinvServHead:invID:مبيعات')
        .query<{LockResult:number}>(`DECLARE @r INT;
          EXEC @r=sp_getapplock @Resource=@resource,@LockMode='Exclusive',
            @LockOwner='Transaction',@LockTimeout=1000;
          SELECT @r LockResult;`);
      expect(held.recordset[0].LockResult).toBeGreaterThanOrEqual(0);
      const result=await retrySqlDeadlock(async mark=>{
        attempts++;
        const tx=new sql.Transaction(pool);
        await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
        try{
          await new sql.Request(tx).query('UPDATE dbo.TblClientLoyalty SET PointsBalance=PointsBalance-1 WHERE ClientID=7');
          const invoice=await allocateInvID(tx,'TblinvServHead','مبيعات',100);
          await new sql.Request(tx).input('id',sql.Int,invoice).query(
            "INSERT dbo.TblinvServHead(invID,invType,ClientID,BranchID) VALUES(@id,N'مبيعات',7,1)");
          mark();await tx.commit();return invoice;
        }catch(error){
          await tx.rollback();
          if(error instanceof InvoiceAllocatorBusyError){
            expect(error.lockResult).toBe(-1);
            error.confirmRollback();
          }
          throw error;
        }
      },{enabled:true,retryAllocatorBusy:true,delay:async()=>{
        // The first debit was rolled back before a second attempt is allowed.
        expect(await snapshot()).toMatchObject({Coins:500,Invoices:0});
        await holder.rollback();released=true;
      }});
      expect(attempts).toBe(2);
      expect(result).toBe(1);
      expect(await snapshot()).toMatchObject({Coins:499,Invoices:1});
    }finally{
      if(!released)await holder.rollback().catch(()=>{});
    }
  });
  it('real SQL eligibility, consent, settlement, acknowledgment, claim and reversal share one original account',async()=>{
    const initial=await snapshot();
    expect(await readStageRewardEligibility(pool,scope,token)).toEqual({balance:500,eligibleItems:[{id:15,priceCoins:200}]});
    expect(await readStageRewardEligibility(pool,scope,'B'.repeat(43))).toBeNull();
    expect(await readStageRewardEligibility(pool,{...scope,accountId:'22222222-2222-4222-8222-222222222222'},token)).toBeNull();
    vi.stubEnv('CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED','false');
    try{expect(await readStageRewardEligibility(pool,scope,token)).toBeNull();}
    finally{vi.unstubAllEnvs();}
    expect(await snapshot()).toEqual(initial);
    const intent=await manageStageRewardIntent(pool,scope,token,{kind:'prepare',consent:{itemId:15,expectedCoins:200}});
    if(!intent||intent.status!=='PENDING')throw Error('PREPARE_FAILED');
    expect(await snapshot()).toEqual(initial);
    const purchase=await buy(intent.requestKey,true);
    if(!purchase.ok)throw Error('PURCHASE_FAILED');
    const {inventoryId,voucherCode}=purchase.receipt;
    expect(await readStageRewardEligibility(pool,scope,token)).toEqual({balance:300,eligibleItems:[]});
    expect(await buy(intent.requestKey,true)).toEqual({...purchase,replayed:true});
    expect(await manageStageRewardIntent(pool,scope,token,{kind:'acknowledge',requestKey:intent.requestKey})).toEqual({status:'ACKNOWLEDGED'});
    expect(await revealStageRewardVoucher(pool,scope,token,inventoryId)).toEqual({inventoryId,voucherCode});
    expect((await buy(intent.requestKey,true)).ok).toBe(false);
    await sell(voucherCode,520);
    expect(await revealStageRewardVoucher(pool,scope,token,inventoryId)).toBeNull();
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'USED',Applied:1,Invoices:1});
    await cancel(520);
    expect(await revealStageRewardVoucher(pool,scope,token,inventoryId)).toEqual({inventoryId,voucherCode});
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'ACTIVE',Applied:0,Reversed:1,Invoices:0});
  });
  it('actual reward route handlers drive a SQL-backed purchase, exact receipt recovery and claim lifecycle',async()=>{
    function request(path:string,body?:unknown,extra:Record<string,string>={}){
      return new NextRequest('https://disposable.example/api/public/cut-club/rewards'+path,{
        method:body===undefined?'GET':'POST',
        headers:{authorization:'Bearer '+fixtureBffKey,'x-cut-club-session':token,'content-type':'application/json',...extra},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),
      });
    }
    async function data(response:Response,status=200){
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toContain('no-store');
      return response.json();
    }
    const baseline=await snapshot();
    await data(await catalogGet(request('',undefined,{authorization:'Bearer invalid'})),401);
    const catalog=await data(await catalogGet(request('')));
    expect(catalog).toMatchObject({ok:true,balance:500,purchaseEnabled:true,items:[{id:15,priceCoins:200,purchaseAvailable:true,serviceId:39,serviceMappingReady:true}]});
    // The shared catalog must not offer a retail product as a redeemable service.
    try{
      await pool.request().query("UPDATE dbo.TblPro SET ProType=N'pro' WHERE ProID=39");
      const retail=await data(await catalogGet(request('')));
      expect(retail).toMatchObject({ok:true,balance:500,items:[{id:15,purchaseAvailable:false,serviceId:null,serviceMappingReady:false}]});
      expect(await snapshot()).toEqual(baseline);
    }finally{
      await pool.request().query("UPDATE dbo.TblPro SET ProType=N'serv' WHERE ProID=39");
    }
    expect(await data(await intentGet(request('/intent')))).toEqual({ok:true,intent:{status:'NONE'}});
    const prepared=await data(await intentPost(request('/intent',{action:'prepare',itemId:15,expectedCoins:200})));
    expect(prepared.intent.status).toBe('PENDING');
    expect(await snapshot()).toEqual(baseline);
    const body={itemId:15,expectedCoins:200,idempotencyKey:prepared.intent.requestKey};
    await data(await purchasePost(request('/purchase',body,{'x-cut-club-session':'B'.repeat(43)})),409);
    expect(await snapshot()).toEqual(baseline);
    const purchase=await data(await purchasePost(request('/purchase',body)));
    expect(purchase).toMatchObject({ok:true,replayed:false,receipt:{itemId:15,coinsCharged:200,balanceAfter:300}});
    const exactHeader={'x-cut-club-request-key':body.idempotencyKey};
    const recovered=await data(await historyGet(request('/purchases',undefined,exactHeader)));
    expect(recovered).toMatchObject({ok:true,status:'COMMITTED',receipt:{itemId:15,coinsCharged:200,inventoryId:purchase.receipt.inventoryId}});
    expect(recovered.receipt).not.toHaveProperty('voucherCode');
    expect(await data(await intentGet(request('/intent')))).toMatchObject({ok:true,intent:{status:'COMMITTED'}});
    const revealHeader={'x-cut-club-inventory-id':String(purchase.receipt.inventoryId)};
    const shown=await data(await voucherGet(request('/voucher',undefined,revealHeader)));
    expect(shown).toEqual({ok:true,voucher:{inventoryId:purchase.receipt.inventoryId,voucherCode:purchase.receipt.voucherCode}});
    await data(await voucherGet(request('/voucher',undefined,{...revealHeader,'x-cut-club-session':'B'.repeat(43)})),401);
    const beforeDenied=await snapshot();
    const denialCases=[
      {change:"UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=SYSUTCDATETIME()",restore:"UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=NULL"},
      {change:"UPDATE dbo.CutClubCustomerSession SET ExpiresAtUtc=DATEADD(MINUTE,-1,SYSUTCDATETIME())",restore:"UPDATE dbo.CutClubCustomerSession SET ExpiresAtUtc=DATEADD(MINUTE,10,SYSUTCDATETIME())"},
      {change:"UPDATE dbo.CutClubMemberAccount SET AccessStatus='SUSPENDED'",restore:"UPDATE dbo.CutClubMemberAccount SET AccessStatus='ENABLED'"},
      {change:"UPDATE dbo.TblClient SET Mobile='01111111111' WHERE ClientID=7",restore:"UPDATE dbo.TblClient SET Mobile='01000000000' WHERE ClientID=7"},
    ];
    for(const {change,restore} of denialCases){
      try{
        await pool.request().query(change);
        await data(await voucherGet(request('/voucher',undefined,revealHeader)),401);
        await data(await purchasePost(request('/purchase',body)),409);
        expect(await snapshot()).toEqual(beforeDenied);
      }finally{await pool.request().query(restore);}
    }
    expect(await data(await voucherGet(request('/voucher',undefined,revealHeader)))).toEqual(shown);
    await data(await intentPost(request('/intent',{action:'acknowledge',requestKey:body.idempotencyKey})));
    await data(await purchasePost(request('/purchase',body)),409);
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'ACTIVE',Invoices:0});
    await sell(shown.voucher.voucherCode,530);
    await data(await voucherGet(request('/voucher',undefined,revealHeader)),404);
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'USED',Applied:1,Invoices:1});
    await cancel(530);
    expect(await data(await voucherGet(request('/voucher',undefined,revealHeader)))).toEqual(shown);
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'ACTIVE',Reversed:1,Invoices:0});
  });
  it('purchased code is redeemed once, cancellation restores it, re-use does not debit again',async()=>{
    const first=await buy();if(!first.ok)throw Error('PURCHASE_FAILED');
    const code=first.receipt.voucherCode;
    expect(first.receipt).toMatchObject({itemId:15,coinsCharged:200,balanceAfter:300});
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'ACTIVE',UsedInvID:null,Applied:0,Reversed:0,UsageRows:0,Invoices:0,Lines:0});
    await sell(code,500);
    await expect(sell(code,501)).rejects.toThrow();
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'USED',UsedInvID:500,Applied:1,Reversed:0,UsageRows:1,Invoices:1,Lines:1});
    await expect(cancel(500,true)).rejects.toThrow('SIMULATED_LATE_DELETE_FAILURE');
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'USED',UsedInvID:500,Applied:1,Reversed:0,UsageRows:1,Invoices:1,Lines:1});
    await cancel(500);
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'ACTIVE',UsedInvID:null,Applied:0,Reversed:1,UsageRows:1,Invoices:0,Lines:0});
    expect(await buy()).toEqual({...first,replayed:true});
    await sell(code,502);
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'USED',UsedInvID:502,Applied:1,Reversed:1,UsageRows:2,Invoices:1,Lines:1});
  });
  it('wrong owner and late invoice failure preserve purchased voucher; concurrent scans create just one invoice',async()=>{
    const first=await buy();if(!first.ok)throw Error('PURCHASE_FAILED');
    const code=first.receipt.voucherCode;
    await expect(sell(code,510,8)).rejects.toThrow();
    await expect(sell(code,511,7,true)).rejects.toThrow('SIMULATED_LATE_SALE_FAILURE');
    expect(await snapshot()).toMatchObject({...paid,VoucherStatus:'ACTIVE',UsedInvID:null,Applied:0,Reversed:0,UsageRows:0,Invoices:0,Lines:0});
    const results=await Promise.allSettled([sell(code,512),sell(code,513)]);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    expect(results.filter(x=>x.status==='rejected')).toHaveLength(1);
    const state=await snapshot();
    expect(state).toMatchObject({...paid,VoucherStatus:'USED',Applied:1,Reversed:0,UsageRows:1,Invoices:1,Lines:1});
    expect([512,513]).toContain(state.UsedInvID);
  });
});
