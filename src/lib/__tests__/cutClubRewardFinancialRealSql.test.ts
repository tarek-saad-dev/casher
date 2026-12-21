import {beforeAll,afterAll,beforeEach,describe,expect,it,vi} from 'vitest';
import mssql from 'mssql';
import {createHash} from 'node:crypto';
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default}));
import {postDisposableReferralCoins} from '@/lib/referrals/programCoinFixtureLedger';
const enabled=process.env.CI==='true' &&
  process.env.CUT_CLUB_REWARD_EPHEMERAL_SQL==='1' &&
  process.env.CUT_CLUB_REWARD_EPHEMERAL_HOST==='127.0.0.1' && !process.env.DB_SERVER && !process.env.CLOUD_DB_SERVER;
const mocked=vi.hoisted(()=>({session:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:mocked.session}));
import {purchaseRewardWithVerifiedSession} from '../cut-club/stagingRewardSettlement';
import {stageRewardPoolReady,createStageSqlRewardPurchasePort,readRecentStageRewardPurchases,readOrPrepareStageRewardIntent,manageStageRewardIntent,revealStageRewardVoucher} from '../cut-club/stagingRewardSqlPort';

const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const key='BATCH_PURCHASE_2026_IDEMPOTENT_AA';
let pool:mssql.ConnectionPool;
const owner=()=>({tenantId:tenant,legacyClientId:7,linkStatus:'ACTIVE',accountId:'11111111-1111-4111-8111-111111111111'});
const request=(idempotencyKey=key,opts:Record<string,unknown>={})=>({
  enabled:true,trustedTenantId:tenant,trustedBranchId:1,
  cookieToken:'A'.repeat(43),
  nowSeconds:Math.floor(Date.now()/1000),
  itemId:15,idempotencyKey,expectedCoins:200,
  stageReady:()=>stageRewardPoolReady(pool),
  verifyOwnedCustomerAndBranch:async()=>{
    const r=await pool.request().query<{C:number}>(`
      SELECT COUNT(*) AS C FROM dbo.TblClient WHERE ClientID=7
        AND TenantId='413d433e-f36b-1410-8820-009ec495c7e1'
    `);
    return r.recordset[0].C===1;
  },
  port:createStageSqlRewardPurchasePort(pool),
  ...opts,
});
async function financial(){
  const r=await pool.request().query<{
    Coins:number;Stock:number;Vouchers:number;Movements:number;Commands:number;
  }>(`
    SELECT (SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=7) AS Coins,
      (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=15) AS Stock,
      (SELECT COUNT(*) FROM dbo.TblClientInventory) AS Vouchers,
      (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger) AS Movements,
      (SELECT COUNT(*) FROM dbo.CutClubRewardCommand) AS Commands
  `);
  return r.recordset[0];
}
describe.skipIf(!enabled)('CUT CLUB staged reward financial settlement in disposable real SQL 2022',()=>{
  beforeAll(async()=>{
    const pass=process.env.CUT_CLUB_REWARD_EPHEMERAL_AGENT_PASSWORD;
    if(!pass)throw Error('MISSING_DISPOSABLE_SQL_PASSWORD');
    pool=await new mssql.ConnectionPool({
      server:'127.0.0.1',port:1433,database:'last132_agent',
      user:'drvo_agent',password:pass,
      options:{encrypt:false,trustServerCertificate:true},
      pool:{max:12,min:0,idleTimeoutMillis:5000},
    }).connect();
    process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED='true';
    process.env.CUT_CLUB_STAGING_REWARD_INTENT_ENABLED='true';
  });
  afterAll(async()=>{await pool?.close();});
  beforeEach(async()=>{
    mocked.session.mockReset().mockResolvedValue(owner());
    await pool.request().query(`
      IF OBJECT_ID(N'dbo.Trg_CutClubFailLedger',N'TR') IS NOT NULL
        DROP TRIGGER dbo.Trg_CutClubFailLedger;
      DELETE FROM dbo.CutClubRewardIntent;
      DELETE FROM dbo.CutClubRewardCommand;
      DELETE FROM dbo.TblClientInventory;
      DELETE FROM dbo.TblLoyaltyPointLedger;
      DELETE FROM dbo.ReferralProgramAllocation;
      DELETE FROM dbo.TblReferralVisitClaim;
      UPDATE dbo.CutClubMemberAccount SET AccessStatus='ENABLED',LinkStatus='ACTIVE',LegacyClientID=7;
      UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=NULL,ExpiresAtUtc=DATEADD(MINUTE,10,SYSUTCDATETIME());
      UPDATE dbo.TblClient SET Mobile='01000000000' WHERE ClientID=7;
      UPDATE dbo.TblClientLoyalty SET PointsBalance=500,LifetimeEarnedPoints=0 WHERE ClientID=7;
      UPDATE dbo.TblLoyaltyStoreItem
        SET StockQuantity=1,ServiceID=39,PriceCoins=200 WHERE ItemID=15;
    `);
  });
  it('stage pool identity and durable idempotency table verified',async()=>{
    expect(await stageRewardPoolReady(pool)).toBe(true);
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
  });
  it('uses one transaction for debit, stock, one ledger, one voucher and command',async()=>{
    const first=await purchaseRewardWithVerifiedSession(request());
    expect(first.ok).toBe(true);
    if(!first.ok)throw Error('PURCHASE_FAILED');
    expect(first.replayed).toBe(false);
    expect(first.receipt).toMatchObject({itemId:15,coinsCharged:200,balanceAfter:300});
    expect(first.receipt.voucherCode).toMatch(/^CUT-[A-F0-9]{40}$/);
    expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
    const replay=await purchaseRewardWithVerifiedSession(request());
    expect(replay).toEqual({...first,replayed:true});
    expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
  });
  it('spends referral-earned coins through the same verified-member intent and store transaction exactly once',async()=>{
    const scope={tenantId:tenant,customerId:7,branchId:1,accountId:owner().accountId};
    const token='A'.repeat(43),consent={itemId:15,expectedCoins:200};
    await pool.request().input('tenant',mssql.UniqueIdentifier,tenant).query(`
      UPDATE dbo.TblClientLoyalty SET PointsBalance=50,LifetimeEarnedPoints=50 WHERE ClientID=7;
      INSERT dbo.TblReferralVisitClaim(TenantId,ClaimID,ReferrerClientID,Status)
        VALUES(@tenant,991,7,N'APPLIED');
      INSERT dbo.ReferralProgramAllocation(TenantId,ClaimID,ReferrerClientID,AwardUnits,InvoiceID,RewardUnit)
        VALUES(@tenant,991,7,150,9901,N'COINS');`);
    expect(await readOrPrepareStageRewardIntent(pool,scope,token,consent)).toBeNull();
    const post=async(replay:boolean)=>{
      const tx=new mssql.Transaction(pool);
      await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
      try{
        const id=await postDisposableReferralCoins(tx,{tenantId:tenant,claimId:991,replay});
        await tx.commit();return id;
      }catch(e){await tx.rollback().catch(()=>null);throw e;}
    };
    // Reuse the actual referral writer; fixture flags exist only within this
    // verified ephemeral-container test, never the shared staging runtime.
    const flags={REFERRAL_EPHEMERAL_SQL:'1',DECEMBER_EPHEMERAL_SQL:'1',CUT_CLUB_EPHEMERAL_SQL:'1',CUT_CLUB_EPHEMERAL_HOST:'127.0.0.1'};
    const prior=Object.fromEntries(Object.keys(flags).map(k=>[k,process.env[k]]));
    try{
      Object.assign(process.env,flags);
      const ledger=await post(false);
      expect(ledger).toBeGreaterThan(0);
      expect(await post(true)).toBe(ledger);
      expect(await financial()).toEqual({Coins:200,Stock:1,Vouchers:0,Movements:1,Commands:0});
      const intent=await readOrPrepareStageRewardIntent(pool,scope,token,consent);
      if(!intent)throw Error('REFERRAL_COINS_INTENT_FAILED');
      const buy=request(intent.requestKey,{requirePreparedIntent:true});
      const purchased=await purchaseRewardWithVerifiedSession(buy);
      if(!purchased.ok)throw Error('REFERRAL_COINS_PURCHASE_FAILED');
      expect(purchased.receipt).toMatchObject({coinsCharged:200,balanceAfter:0,itemId:15});
      expect(await purchaseRewardWithVerifiedSession(buy)).toEqual({...purchased,replayed:true});
      expect(await post(true)).toBe(ledger);
      expect(await financial()).toEqual({Coins:0,Stock:0,Vouchers:1,Movements:2,Commands:1});
      const movements=await pool.request().query(`
        SELECT PointsDelta,PointsBefore,PointsAfter FROM dbo.TblLoyaltyPointLedger WHERE ClientID=7 ORDER BY LedgerID;`);
      expect(movements.recordset).toEqual([{PointsDelta:150,PointsBefore:50,PointsAfter:200},{PointsDelta:-200,PointsBefore:200,PointsAfter:0}]);
      expect((await pool.request().query('SELECT LifetimeEarnedPoints FROM dbo.TblClientLoyalty WHERE ClientID=7')).recordset[0].LifetimeEarnedPoints).toBe(200);
    }finally{
      for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
    }
  });
  it.each(['pro', ''])('rejects a non-service mapping (%s) before spending, including after consent',async(proType)=>{
    const scope={tenantId:tenant,customerId:7,branchId:1,accountId:owner().accountId};
    const token='A'.repeat(43),consent={itemId:15,expectedCoins:200};
    const initial=await financial();
    const setType=async(value:string)=>pool.request().input('type',mssql.NVarChar(50),value)
      .query('UPDATE dbo.TblPro SET ProType=@type WHERE ProID=39');
    try{
      await setType(proType);
      expect(await readOrPrepareStageRewardIntent(pool,scope,token,consent)).toBeNull();
      expect((await purchaseRewardWithVerifiedSession(request())).ok).toBe(false);
      expect(await financial()).toEqual(initial);
      await setType('serv');
      const intent=await readOrPrepareStageRewardIntent(pool,scope,token,consent);
      if(!intent)throw Error('INTENT_PREPARE_FAILED');
      await setType(proType);
      expect((await purchaseRewardWithVerifiedSession(request(intent.requestKey,{requirePreparedIntent:true}))).ok).toBe(false);
      expect(await financial()).toEqual(initial);
    }finally{await setType('serv');}
  });
  it('catalog price changed after consent: no debit, then original receipt replay survives a later price change',async()=>{
    await pool.request().query('UPDATE dbo.TblLoyaltyStoreItem SET PriceCoins=201 WHERE ItemID=15');
    expect((await purchaseRewardWithVerifiedSession(request())).ok).toBe(false);
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
    const first=await purchaseRewardWithVerifiedSession(request(key,{expectedCoins:201}));
    if(!first.ok)throw Error('PURCHASE_FAILED');
    expect(first.receipt.coinsCharged).toBe(201);
    await pool.request().query('UPDATE dbo.TblLoyaltyStoreItem SET PriceCoins=220 WHERE ItemID=15');
    expect(await purchaseRewardWithVerifiedSession(request(key,{expectedCoins:201}))).toEqual({...first,replayed:true});
    expect((await purchaseRewardWithVerifiedSession(request(key,{expectedCoins:220}))).ok).toBe(false);
    expect(await financial()).toEqual({Coins:299,Stock:0,Vouchers:1,Movements:1,Commands:1});
  });
  it('recovers a committed receipt without its secret code or any additional writes, only for its current owner',async()=>{
    const scope={tenantId:tenant,customerId:7,branchId:1};
    const token='A'.repeat(43);
    expect(await readRecentStageRewardPurchases(pool,scope,token)).toEqual([]);
    expect(await readRecentStageRewardPurchases(pool,scope,token,key)).toEqual([]);
    const first=await purchaseRewardWithVerifiedSession(request());
    if(!first.ok)throw Error('PURCHASE_FAILED');
    const history=await readRecentStageRewardPurchases(pool,scope,token);
    expect(history).toEqual([{
      itemId:15,inventoryId:first.receipt.inventoryId,coinsCharged:200,balanceAfter:300,
      createdAtUtc:expect.any(String),
    }]);
    expect(await readRecentStageRewardPurchases(pool,scope,token,key)).toEqual(history);
    expect(await readRecentStageRewardPurchases(pool,scope,token,'OTHER_VALID_REQUEST_KEY_123')).toEqual([]);
    expect(await readRecentStageRewardPurchases(pool,scope,token,'bad')).toBeNull();
    expect(await readRecentStageRewardPurchases(pool,{...scope,customerId:8},token,key)).toBeNull();
    expect(await readRecentStageRewardPurchases(pool,{...scope,customerId:8},token)).toBeNull();
    expect(await readRecentStageRewardPurchases(pool,scope,'B'.repeat(43))).toBeNull();
    await pool.request().query("UPDATE dbo.CutClubMemberAccount SET AccessStatus='SUSPENDED'");
    expect(await readRecentStageRewardPurchases(pool,scope,token)).toBeNull();
    expect(await readRecentStageRewardPurchases(pool,scope,token,key)).toBeNull();
    expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
  });
  it('rejects invalid initial consent price, unavailable stock and insufficient balance before creating intent',async()=>{
    const scope={tenantId:tenant,customerId:7,branchId:1,accountId:'11111111-1111-4111-8111-111111111111'};
    const token='A'.repeat(43),consent={itemId:15,expectedCoins:200};
    expect(await readOrPrepareStageRewardIntent(pool,scope,token,{...consent,expectedCoins:201})).toBeNull();
    expect(await manageStageRewardIntent(pool,scope,token,{kind:'read'})).toEqual({status:'NONE'});
    await pool.request().query("UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=0 WHERE ItemID=15");
    expect(await readOrPrepareStageRewardIntent(pool,scope,token,consent)).toBeNull();
    await pool.request().query("UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=1,PriceCoins=501 WHERE ItemID=15");
    expect(await readOrPrepareStageRewardIntent(pool,scope,token,{...consent,expectedCoins:501})).toBeNull();
    await pool.request().query("UPDATE dbo.TblLoyaltyStoreItem SET PriceCoins=200 WHERE ItemID=15");
    expect(await manageStageRewardIntent(pool,scope,token,{kind:'read'})).toEqual({status:'NONE'});
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
    expect(await readOrPrepareStageRewardIntent(pool,scope,token,consent)).toMatchObject({status:'PENDING',expectedCoins:200});
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
  });
  it('durable server intent survives reload, concurrent prepare and expiry; no second debit or account leak',async()=>{
    const scope={tenantId:tenant,customerId:7,branchId:1,accountId:'11111111-1111-4111-8111-111111111111'};
    const token='A'.repeat(43),consent={itemId:15,expectedCoins:200};
    expect(await readOrPrepareStageRewardIntent(pool,scope,token)).toBeNull();
    const [a,b]=await Promise.all([
      readOrPrepareStageRewardIntent(pool,scope,token,consent),
      readOrPrepareStageRewardIntent(pool,scope,token,consent),
    ]);
    if(!a||!b)throw Error('INTENT_PREPARE_FAILED');
    expect(a).toEqual(b);
    expect(a.status).toBe('PENDING');
    expect(await readOrPrepareStageRewardIntent(pool,scope,token)).toEqual(a);
    expect(await readOrPrepareStageRewardIntent(pool,scope,token,{...consent,expectedCoins:201})).toBeNull();
    expect(await readOrPrepareStageRewardIntent(pool,{...scope,branchId:2},token,consent)).toBeNull();
    expect(await readOrPrepareStageRewardIntent(pool,{...scope,accountId:'22222222-2222-4222-8222-222222222222'},token)).toBeNull();
    expect(await readOrPrepareStageRewardIntent(pool,scope,'B'.repeat(43))).toBeNull();
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
    const required={requirePreparedIntent:true};
    expect((await purchaseRewardWithVerifiedSession(request(key,required))).ok).toBe(false);
    expect((await purchaseRewardWithVerifiedSession(request(a.requestKey,{...required,expectedCoins:201}))).ok).toBe(false);
    expect((await purchaseRewardWithVerifiedSession(request(a.requestKey,{...required,trustedBranchId:2}))).ok).toBe(false);
    mocked.session.mockResolvedValueOnce({...owner(),accountId:'22222222-2222-4222-8222-222222222222'});
    expect((await purchaseRewardWithVerifiedSession(request(a.requestKey,required))).ok).toBe(false);
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
    const [purchased,replay]=await Promise.all([
      purchaseRewardWithVerifiedSession(request(a.requestKey,required)),
      purchaseRewardWithVerifiedSession(request(a.requestKey,required)),
    ]);
    expect(purchased.ok&&replay.ok).toBe(true);
    if(purchased.ok&&replay.ok){expect(purchased.receipt).toEqual(replay.receipt);expect([purchased.replayed,replay.replayed].sort()).toEqual([false,true]);}
    if(!purchased.ok)throw Error('INTENT_TEST_PURCHASE_FAILED');
    expect(await readOrPrepareStageRewardIntent(pool,scope,token)).toEqual({...a,status:'COMMITTED'});
    await pool.request().query("UPDATE dbo.CutClubRewardIntent SET CreatedAtUtc=DATEADD(MINUTE,-20,SYSUTCDATETIME()),ConsentExpiresAtUtc=DATEADD(MINUTE,-5,SYSUTCDATETIME())");
    expect(await purchaseRewardWithVerifiedSession(request(a.requestKey,required))).toEqual({...purchased,replayed:true});
    expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
    await pool.request().query("UPDATE dbo.CutClubMemberAccount SET AccessStatus='SUSPENDED'");
    expect(await readOrPrepareStageRewardIntent(pool,scope,token)).toBeNull();
  });
  it('expired uncertain intent remains recoverable and cannot be silently replaced',async()=>{
    const scope={tenantId:tenant,customerId:7,branchId:1,accountId:'11111111-1111-4111-8111-111111111111'};
    const token='A'.repeat(43),consent={itemId:15,expectedCoins:200};
    const first=await readOrPrepareStageRewardIntent(pool,scope,token,consent);
    if(!first)throw Error('INTENT_PREPARE_FAILED');
    await pool.request().query("UPDATE dbo.CutClubRewardIntent SET CreatedAtUtc=DATEADD(MINUTE,-20,SYSUTCDATETIME()),ConsentExpiresAtUtc=DATEADD(MINUTE,-5,SYSUTCDATETIME())");
    const expired=await readOrPrepareStageRewardIntent(pool,scope,token);
    expect(expired).toMatchObject({requestKey:first.requestKey,status:'EXPIRED_UNCONFIRMED'});
    expect(await readOrPrepareStageRewardIntent(pool,scope,token,consent)).toEqual(expired);
    expect((await purchaseRewardWithVerifiedSession(request(first.requestKey,{requirePreparedIntent:true}))).ok).toBe(false);
    expect(await readOrPrepareStageRewardIntent(pool,scope,token,{...consent,expectedCoins:201})).toBeNull();
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
  });
  it('cancellation and acknowledgement serialize with settlement and reject stale keys',async()=>{
    const scope={tenantId:tenant,customerId:7,branchId:1,accountId:'11111111-1111-4111-8111-111111111111'};
    const token='A'.repeat(43),consent={itemId:15,expectedCoins:200},required={requirePreparedIntent:true};
    expect(await manageStageRewardIntent(pool,scope,token,{kind:'read'})).toEqual({status:'NONE'});
    expect(await manageStageRewardIntent(pool,scope,'B'.repeat(43),{kind:'read'})).toBeNull();
    const a=await readOrPrepareStageRewardIntent(pool,scope,token,consent);
    if(!a)throw Error('INTENT_PREPARE_FAILED');
    expect(await manageStageRewardIntent(pool,scope,token,{kind:'acknowledge',requestKey:a.requestKey})).toBeNull();
    expect(await manageStageRewardIntent(pool,scope,token,{kind:'cancel',requestKey:key})).toBeNull();
    expect(await manageStageRewardIntent(pool,scope,token,{kind:'cancel',requestKey:a.requestKey})).toEqual({status:'CANCELLED'});
    expect((await purchaseRewardWithVerifiedSession(request(a.requestKey,required))).ok).toBe(false);
    const b=await readOrPrepareStageRewardIntent(pool,scope,token,consent);
    if(!b)throw Error('INTENT_PREPARE_FAILED');
    expect(b.requestKey).not.toBe(a.requestKey);
    const [buy,cancel]=await Promise.all([
      purchaseRewardWithVerifiedSession(request(b.requestKey,required)),
      manageStageRewardIntent(pool,scope,token,{kind:'cancel',requestKey:b.requestKey}),
    ]);
    if(buy.ok){
      expect(cancel).toBeNull();
      expect(await manageStageRewardIntent(pool,scope,token,{kind:'cancel',requestKey:b.requestKey})).toBeNull();
      expect(await manageStageRewardIntent(pool,scope,token,{kind:'acknowledge',requestKey:b.requestKey})).toEqual({status:'ACKNOWLEDGED'});
      expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
      expect(await readRecentStageRewardPurchases(pool,scope,token,b.requestKey)).toHaveLength(1);
    }else{
      expect(cancel).toEqual({status:'CANCELLED'});
      expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
    }
    expect(await manageStageRewardIntent(pool,scope,token,{kind:'read'})).toEqual({status:'NONE'});
    expect((await purchaseRewardWithVerifiedSession(request(b.requestKey,required))).ok).toBe(false);
  });
  it('reveals only active voucher for original verified purchasing account after acknowledgement',async()=>{
    const scope={tenantId:tenant,customerId:7,branchId:1,accountId:'11111111-1111-4111-8111-111111111111'};
    const token='A'.repeat(43);
    const intent=await readOrPrepareStageRewardIntent(pool,scope,token,{itemId:15,expectedCoins:200});
    if(!intent)throw Error('INTENT_PREPARE_FAILED');
    const buy=await purchaseRewardWithVerifiedSession(request(intent.requestKey,{requirePreparedIntent:true}));
    if(!buy.ok)throw Error('PURCHASE_FAILED');
    const id=buy.receipt.inventoryId;
    expect(await manageStageRewardIntent(pool,scope,token,{kind:'acknowledge',requestKey:intent.requestKey})).toEqual({status:'ACKNOWLEDGED'});
    expect(await revealStageRewardVoucher(pool,scope,token,id)).toEqual({inventoryId:id,voucherCode:buy.receipt.voucherCode});
    expect(await revealStageRewardVoucher(pool,scope,token,id+1)).toBeNull();
    expect(await revealStageRewardVoucher(pool,scope,'B'.repeat(43),id)).toBeNull();
    expect(await revealStageRewardVoucher(pool,{...scope,customerId:8},token,id)).toBeNull();
    await pool.request().query("UPDATE dbo.TblClientInventory SET Status='USED'");
    expect(await revealStageRewardVoucher(pool,scope,token,id)).toBeNull();
    await pool.request().query("UPDATE dbo.TblClientInventory SET Status='ACTIVE',ExpiresAt=DATEADD(DAY,-1,GETDATE())");
    expect(await revealStageRewardVoucher(pool,scope,token,id)).toBeNull();
    await pool.request().query("UPDATE dbo.TblClientInventory SET ExpiresAt=NULL");
    await pool.request().query("UPDATE dbo.CutClubRewardCommand SET PurchaseAccountId=NULL");
    expect(await revealStageRewardVoucher(pool,scope,token,id)).toBeNull();
    expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
  });
  it('real account relink cannot transfer original history, voucher or replay capability',async()=>{
    const original={tenantId:tenant,customerId:7,branchId:1,accountId:'11111111-1111-4111-8111-111111111111'};
    const replacement={...original,accountId:'22222222-2222-4222-8222-222222222222'};
    const token='A'.repeat(43),other='B'.repeat(43);
    const digest=createHash('sha256').update('cutclub-member-session-v1:').update(other).digest('hex');
    const intent=await readOrPrepareStageRewardIntent(pool,original,token,{itemId:15,expectedCoins:200});
    if(!intent)throw Error('INTENT_PREPARE_FAILED');
    const buy=await purchaseRewardWithVerifiedSession(request(intent.requestKey,{requirePreparedIntent:true}));
    if(!buy.ok)throw Error('PURCHASE_FAILED');
    const id=buy.receipt.inventoryId;
    expect(await readRecentStageRewardPurchases(pool,original,token,undefined,original.accountId)).toHaveLength(1);
    expect(await manageStageRewardIntent(pool,original,token,{kind:'acknowledge',requestKey:intent.requestKey})).toEqual({status:'ACKNOWLEDGED'});
    try{
      await pool.request().input('newAccount',mssql.UniqueIdentifier,replacement.accountId)
        .input('digest',mssql.Char(64),digest).query(`
          UPDATE dbo.CutClubMemberAccount SET LegacyClientID=NULL,LinkStatus='REVIEW_REQUIRED'
          WHERE AccountID='11111111-1111-4111-8111-111111111111';
          INSERT dbo.CutClubMemberAccount(AccountID,TenantId,LegacyClientID,PhoneNormalized,LinkStatus,AccessStatus)
          VALUES(@newAccount,'413d433e-f36b-1410-8820-009ec495c7e1',7,'201000000000','ACTIVE','ENABLED');
          INSERT dbo.CutClubCustomerSession(TokenDigest,TenantId,AccountID,RevokedAtUtc,ExpiresAtUtc)
          VALUES(@digest,'413d433e-f36b-1410-8820-009ec495c7e1',@newAccount,NULL,DATEADD(MINUTE,10,SYSUTCDATETIME()));
        `);
      expect(await readRecentStageRewardPurchases(pool,replacement,other,undefined,replacement.accountId)).toEqual([]);
      expect(await readRecentStageRewardPurchases(pool,replacement,other,intent.requestKey,replacement.accountId)).toEqual([]);
      expect(await readRecentStageRewardPurchases(pool,original,token,undefined,original.accountId)).toBeNull();
      expect(await revealStageRewardVoucher(pool,replacement,other,id)).toBeNull();
      expect(await revealStageRewardVoucher(pool,original,token,id)).toBeNull();
      mocked.session.mockResolvedValueOnce({...owner(),accountId:replacement.accountId});
      expect((await purchaseRewardWithVerifiedSession(request(intent.requestKey,{cookieToken:other,requirePreparedIntent:true}))).ok).toBe(false);
      expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
    }finally{
      await pool.request().input('newAccount',mssql.UniqueIdentifier,replacement.accountId).query(`
        DELETE dbo.CutClubCustomerSession WHERE AccountID=@newAccount;
        DELETE dbo.CutClubMemberAccount WHERE AccountID=@newAccount;
        UPDATE dbo.CutClubMemberAccount SET LegacyClientID=7,LinkStatus='ACTIVE'
          WHERE AccountID='11111111-1111-4111-8111-111111111111';
      `);
    }
    expect(await revealStageRewardVoucher(pool,original,token,id)).toEqual({inventoryId:id,voucherCode:buy.receipt.voucherCode});
  });
  it('two parallel SQL connections and the SAME key settle exactly once',async()=>{
    const [a,b]=await Promise.all([
      purchaseRewardWithVerifiedSession(request()),
      purchaseRewardWithVerifiedSession(request()),
    ]);
    expect(a.ok&&b.ok).toBe(true);
    if(!a.ok||!b.ok)throw Error('CONCURRENT_REQUEST_FAILED');
    expect(a.receipt).toEqual(b.receipt);
    expect([a.replayed,b.replayed].sort()).toEqual([false,true]);
    expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
  });
  it('two different keys cannot oversell one stock unit',async()=>{
    const [a,b]=await Promise.all([
      purchaseRewardWithVerifiedSession(request(key)),
      purchaseRewardWithVerifiedSession(request('ANOTHER_VALID_IDEMPOTENCY_KEY_2026')),
    ]);
    expect([a.ok,b.ok].sort()).toEqual([false,true]);
    expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
  });
  it('isolates ledger keys for separate verified customers using the same request key',async()=>{
    // Temporary second synthetic account in this disposable database only.
    const account='33333333-3333-4333-8333-333333333333';
    const token='C'.repeat(43);
    const digest=createHash('sha256').update('cutclub-member-session-v1:').update(token).digest('hex');
    try{
      await pool.request().input('account',mssql.UniqueIdentifier,account)
        .input('digest',mssql.Char(64),digest).query(`
          INSERT dbo.TblClient(ClientID,TenantId,Mobile)
            VALUES(8,'413d433e-f36b-1410-8820-009ec495c7e1','01000000001');
          INSERT dbo.TblClientLoyalty(ClientLoyaltyID,ClientID,PointsBalance,TierID,IsActive)
            VALUES(101,8,500,1,1);
          INSERT dbo.CutClubMemberAccount(AccountID,TenantId,LegacyClientID,PhoneNormalized,LinkStatus,AccessStatus)
            VALUES(@account,'413d433e-f36b-1410-8820-009ec495c7e1',8,'201000000001','ACTIVE','ENABLED');
          INSERT dbo.CutClubCustomerSession(TokenDigest,TenantId,AccountID,RevokedAtUtc,ExpiresAtUtc)
            VALUES(@digest,'413d433e-f36b-1410-8820-009ec495c7e1',@account,NULL,DATEADD(MINUTE,10,SYSUTCDATETIME()));
          UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=2 WHERE ItemID=15;
        `);
      const first=await purchaseRewardWithVerifiedSession(request());
      expect(first).toMatchObject({ok:true,replayed:false});
      mocked.session.mockResolvedValue({...owner(),legacyClientId:8,accountId:account});
      const secondRequest=request(key,{cookieToken:token,verifyOwnedCustomerAndBranch:async()=>{
        const r=await pool.request().input('tenant',mssql.UniqueIdentifier,tenant)
          .query<{C:number}>('SELECT COUNT(*) AS C FROM dbo.TblClient WHERE ClientID=8 AND TenantId=@tenant');
        return r.recordset[0].C===1;
      }});
      const second=await purchaseRewardWithVerifiedSession(secondRequest);
      expect(second).toMatchObject({ok:true,replayed:false});
      expect(await purchaseRewardWithVerifiedSession(secondRequest)).toEqual({...second,replayed:true});
      const ledger=await pool.request().query<{ClientID:number;IdempotencyKey:string}>(`
        SELECT ClientID,IdempotencyKey FROM dbo.TblLoyaltyPointLedger ORDER BY ClientID
      `);
      expect(ledger.recordset.map(x=>x.ClientID)).toEqual([7,8]);
      expect(ledger.recordset.map(x=>x.IdempotencyKey)).toEqual([7,8].map(clientId=>'CLUB2-'+
        createHash('sha256').update(JSON.stringify([tenant,clientId,key])).digest('hex')));
      expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:2,Movements:2,Commands:2});
      const secondBalance=await pool.request().query('SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=8');
      expect(secondBalance.recordset[0].PointsBalance).toBe(300);
    }finally{
      await pool.request().input('account',mssql.UniqueIdentifier,account).query(`
        DELETE dbo.CutClubRewardIntent WHERE CustomerId=8;
        DELETE dbo.CutClubRewardCommand WHERE CustomerId=8;
        DELETE dbo.TblClientInventory WHERE ClientID=8;
        DELETE dbo.TblLoyaltyPointLedger WHERE ClientID=8;
        DELETE dbo.CutClubCustomerSession WHERE AccountID=@account;
        DELETE dbo.CutClubMemberAccount WHERE AccountID=@account;
        DELETE dbo.TblClientLoyalty WHERE ClientID=8;
        DELETE dbo.TblClient WHERE ClientID=8;
      `);
      mocked.session.mockResolvedValue(owner());
    }
  });
  it('failed ledger insert rolls back balance, stock, voucher and command',async()=>{
    await pool.request().query(`
      CREATE TRIGGER dbo.Trg_CutClubFailLedger ON dbo.TblLoyaltyPointLedger
      AFTER INSERT AS BEGIN THROW 51995,'SIMULATED_LEDGER_FAILURE',1; END;
    `);
    const result=await purchaseRewardWithVerifiedSession(request());
    expect(result.ok).toBe(false);
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
  });
  it('mismatched/unmapped real service blocks debit and voucher issuance',async()=>{
    await pool.request().query(`UPDATE dbo.TblLoyaltyStoreItem SET ServiceID=NULL WHERE ItemID=15`);
    expect((await purchaseRewardWithVerifiedSession(request())).ok).toBe(false);
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
  });
  it('suspended/review accounts cannot settle even if they have a historic balance',async()=>{
    mocked.session.mockResolvedValueOnce({tenantId:tenant,legacyClientId:7,linkStatus:'SUSPENDED'});
    expect((await purchaseRewardWithVerifiedSession(request())).ok).toBe(false);
    mocked.session.mockResolvedValueOnce({tenantId:tenant,legacyClientId:null,linkStatus:'REVIEW_REQUIRED'});
    expect((await purchaseRewardWithVerifiedSession(request())).ok).toBe(false);
    expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
  });
  it('rejects a stale preflight session when SQL moderation, revocation, expiry or phone changed',async()=>{
    const original=await financial();
    const changes=[
      ["UPDATE dbo.CutClubMemberAccount SET AccessStatus='SUSPENDED'","UPDATE dbo.CutClubMemberAccount SET AccessStatus='ENABLED'"],
      ["UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=SYSUTCDATETIME()","UPDATE dbo.CutClubCustomerSession SET RevokedAtUtc=NULL"],
      ["UPDATE dbo.CutClubCustomerSession SET ExpiresAtUtc=DATEADD(SECOND,-1,SYSUTCDATETIME())","UPDATE dbo.CutClubCustomerSession SET ExpiresAtUtc=DATEADD(MINUTE,10,SYSUTCDATETIME())"],
      ["UPDATE dbo.TblClient SET Mobile='01200000000' WHERE ClientID=7","UPDATE dbo.TblClient SET Mobile='01000000000' WHERE ClientID=7"],
    ];
    for(const [deny,restore] of changes){
      await pool.request().query(deny);
      try{
        expect((await purchaseRewardWithVerifiedSession(request())).ok).toBe(false);
        expect(await financial()).toEqual(original);
      }finally{await pool.request().query(restore);}
    }
    expect((await purchaseRewardWithVerifiedSession(request())).ok).toBe(true);
    await pool.request().query("UPDATE dbo.CutClubMemberAccount SET AccessStatus='SUSPENDED'");
    expect((await purchaseRewardWithVerifiedSession(request())).ok).toBe(false);
    expect(await financial()).toEqual({Coins:300,Stock:0,Vouchers:1,Movements:1,Commands:1});
  });
  it('disabled flag denies without starting a transaction',async()=>{
    process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED='false';
    try{
      expect((await purchaseRewardWithVerifiedSession(request())).ok).toBe(false);
      expect(await financial()).toEqual({Coins:500,Stock:1,Vouchers:0,Movements:0,Commands:0});
    }finally{
      process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED='true';
    }
  });
});
