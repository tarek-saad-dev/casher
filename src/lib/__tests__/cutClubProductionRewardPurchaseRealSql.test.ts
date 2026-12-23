import {beforeAll,afterAll,describe,expect,it,vi} from 'vitest';
import mssql from 'mssql';
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default}));
const enabled=process.env.CI==='true'&&process.env.CUT_CLUB_REWARD_EPHEMERAL_SQL==='1'&&
  process.env.CUT_CLUB_REWARD_EPHEMERAL_HOST==='127.0.0.1'&&!process.env.DB_SERVER&&!process.env.CLOUD_DB_SERVER;
const mocked=vi.hoisted(()=>({session:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:mocked.session}));
import {purchaseRewardWithVerifiedSession} from '../cut-club/stagingRewardSettlement';
import {
  productionRewardPoolReady,createProductionSqlRewardPurchasePort,verifyProductionRewardOwnerBranch,
} from '../cut-club/stagingRewardSqlPort';

const DB='cutclub_prod_disposable';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const account='11111111-1111-4111-8111-111111111111';
let pool:mssql.ConnectionPool;
const buy=(idempotencyKey:string,opts:Record<string,unknown>={})=>purchaseRewardWithVerifiedSession({
  enabled:true,requirePreparedIntent:false,trustedTenantId:tenant,trustedBranchId:1,
  cookieToken:'A'.repeat(43),nowSeconds:Math.floor(Date.now()/1000),
  itemId:15,idempotencyKey,expectedCoins:100,
  stageReady:()=>productionRewardPoolReady(pool,DB),
  verifyOwnedCustomerAndBranch:owner=>verifyProductionRewardOwnerBranch(pool,owner),
  port:createProductionSqlRewardPurchasePort(pool,DB),
  ...opts,
});
async function state(){
  const r=await pool.request().query(`
    SELECT (SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=7) Coins,
      (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=15) Stock,
      (SELECT COUNT(*) FROM dbo.TblClientInventory) Vouchers,
      (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger WHERE MovementType=N'STORE_PURCHASE') Movements,
      (SELECT COUNT(*) FROM dbo.CutClubRewardCommand) Commands,
      (SELECT COUNT(*) FROM dbo.CutClubRewardCommand WHERE PurchaseAccountId='${account}') WithAccount`);
  const x=r.recordset[0];
  return {coins:Number(x.Coins),stock:Number(x.Stock),vouchers:x.Vouchers,movements:x.Movements,commands:x.Commands,withAccount:x.WithAccount};
}
describe.skipIf(!enabled)('CUT CLUB production reward purchase in disposable SQL Server 2022',()=>{
  beforeAll(async()=>{
    pool=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,database:DB,user:'sa',
      password:process.env.CUT_CLUB_REWARD_EPHEMERAL_SA_PASSWORD!,options:{encrypt:false,trustServerCertificate:true},
      pool:{max:12,min:0}}).connect();
    process.env.CUT_CLUB_REWARD_PURCHASE_PRODUCTION='1';
    delete process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED;
    mocked.session.mockResolvedValue({tenantId:tenant,legacyClientId:7,linkStatus:'ACTIVE',accountId:account});
  });
  afterAll(async()=>{await pool?.close();});

  it('checks branch ownership and refuses the staging database name',async()=>{
    expect(await verifyProductionRewardOwnerBranch(pool,{tenantId:tenant,customerId:7,branchId:1})).toBe(true);
    expect(await verifyProductionRewardOwnerBranch(pool,{tenantId:tenant,customerId:7,branchId:9})).toBe(false);
    expect(await productionRewardPoolReady(pool,DB)).toBe(true);
    expect(await productionRewardPoolReady(pool,'last132_agent')).toBe(false);
    expect(await productionRewardPoolReady(pool,'some_other_db')).toBe(false);
  });
  it('buys once from counted stock, debits only the session owner, and replays without a second charge',async()=>{
    const before=await state();
    expect(before).toMatchObject({coins:500,stock:2,vouchers:0,commands:0});
    const first=await buy('PROD-PURCHASE-KEY-0000000001');
    expect(first).toMatchObject({ok:true,replayed:false,receipt:{itemId:15,coinsCharged:100,balanceAfter:400}});
    if(!first.ok)throw Error('unreachable');
    expect(first.receipt.voucherCode).toMatch(/^CUT-[A-F0-9]{40}$/);
    expect(await state()).toMatchObject({coins:400,stock:1,vouchers:1,movements:1,commands:1,withAccount:1});
    const again=await buy('PROD-PURCHASE-KEY-0000000001');
    expect(again).toMatchObject({ok:true,replayed:true,receipt:{inventoryId:first.receipt.inventoryId}});
    expect(await state()).toMatchObject({coins:400,stock:1,vouchers:1,commands:1});
  });
  it('refuses a changed price, an unlimited-stock reward and a database name mismatch, charging nothing',async()=>{
    const before=await state();
    expect(await buy('PROD-PURCHASE-KEY-0000000002',{expectedCoins:99})).toEqual({ok:false,reason:'unavailable'});
    expect(await buy('PROD-PURCHASE-KEY-0000000003',{itemId:16,expectedCoins:50})).toEqual({ok:false,reason:'unavailable'});
    expect(await buy('PROD-PURCHASE-KEY-0000000004',{port:createProductionSqlRewardPurchasePort(pool,'wrong_db')})).toEqual({ok:false,reason:'unavailable'});
    expect(await state()).toEqual(before);
  });
  it('sells the last unit to exactly one of many concurrent buyers',async()=>{
    expect((await state()).stock).toBe(1);
    const results=await Promise.all(Array.from({length:6},(_,i)=>buy('PROD-PURCHASE-RACE-000000000'+i)));
    expect(results.filter(r=>r.ok)).toHaveLength(1);
    expect(await state()).toMatchObject({coins:300,stock:0,vouchers:2,movements:2,commands:2});
  });
  it('refuses at zero stock and when the switch is off',async()=>{
    const before=await state();
    expect(await buy('PROD-PURCHASE-KEY-0000000005')).toEqual({ok:false,reason:'unavailable'});
    await pool.request().query(`UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=5 WHERE ItemID=15`);
    process.env.CUT_CLUB_REWARD_PURCHASE_PRODUCTION='0';
    expect(await buy('PROD-PURCHASE-KEY-0000000006')).toEqual({ok:false,reason:'unavailable'});
    process.env.CUT_CLUB_REWARD_PURCHASE_PRODUCTION='1';
    expect(await state()).toMatchObject({coins:before.coins,vouchers:before.vouchers,commands:before.commands,stock:5});
  });
  it('sells a newly created reward linked to a real service, and refuses unlinked or archived ones',async()=>{
    const before=await state();
    expect(await buy('PROD-PURCHASE-KEY-0000000102',{itemId:102,expectedCoins:40})).toEqual({ok:false,reason:'unavailable'});
    expect(await buy('PROD-PURCHASE-KEY-0000000103',{itemId:103,expectedCoins:40})).toEqual({ok:false,reason:'unavailable'});
    const r=await buy('PROD-PURCHASE-KEY-0000000101',{itemId:101,expectedCoins:40});
    expect(r).toMatchObject({ok:true,replayed:false,receipt:{itemId:101,coinsCharged:40,balanceAfter:before.coins-40}});
    const stock=await pool.request().query(`SELECT StockQuantity S FROM dbo.TblLoyaltyStoreItem WHERE ItemID=101`);
    expect(stock.recordset[0].S).toBe(0);
    expect(await buy('PROD-PURCHASE-KEY-0000000104',{itemId:101,expectedCoins:40})).toEqual({ok:false,reason:'unavailable'});
  });
  it('refuses when the balance is lower than the price',async()=>{
    await pool.request().query(`UPDATE dbo.TblClientLoyalty SET PointsBalance=99 WHERE ClientID=7`);
    expect(await buy('PROD-PURCHASE-KEY-0000000007')).toEqual({ok:false,reason:'unavailable'});
    expect(await state()).toMatchObject({coins:99,stock:5});
  });
});
