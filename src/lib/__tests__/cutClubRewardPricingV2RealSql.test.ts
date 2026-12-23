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
  productionRewardPoolReady,createProductionSqlRewardPurchasePort,verifyProductionRewardOwnerBranch,readLockedMemberGems,
} from '../cut-club/stagingRewardSqlPort';

/** Runs after cutClubProductionRewardPurchaseRealSql on the same disposable database (seeded with migrations 049 and 050). */
const DB='cutclub_prod_disposable';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const account='33333333-3333-4333-8333-333333333333';
let pool:mssql.ConnectionPool;
const buy=(idempotencyKey:string,itemId:number,expectedCoins:number,expectedGems:number,v2=true)=>purchaseRewardWithVerifiedSession({
  enabled:true,requirePreparedIntent:false,trustedTenantId:tenant,trustedBranchId:1,
  cookieToken:'B'.repeat(43),nowSeconds:Math.floor(Date.now()/1000),
  itemId,idempotencyKey,expectedCoins,expectedGems,
  stageReady:()=>productionRewardPoolReady(pool,DB,v2),
  verifyOwnedCustomerAndBranch:owner=>verifyProductionRewardOwnerBranch(pool,owner),
  port:createProductionSqlRewardPurchasePort(pool,DB,v2),
});
async function gems(){
  const tx=new mssql.Transaction(pool);await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
  try{const g=await readLockedMemberGems(tx,{tenantId:tenant,customerId:8});await tx.commit();return g;}
  catch(e){await tx.rollback();throw e;}
}
async function state(){
  const r=await pool.request().query(`
    SELECT (SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=8) Coins,
      (SELECT COUNT(*) FROM dbo.TblClientInventory WHERE ClientID=8) Vouchers,
      (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger WHERE ClientID=8) Movements,
      (SELECT COUNT(*) FROM dbo.CutClubRewardCommand WHERE CustomerId=8) Commands,
      (SELECT ISNULL(SUM(GemsCharged),0) FROM dbo.CutClubRewardCommand WHERE CustomerId=8) GemsCharged`);
  const x=r.recordset[0];
  return {coins:Number(x.Coins),vouchers:x.Vouchers,movements:x.Movements,commands:x.Commands,gemsCharged:x.GemsCharged};
}
describe.skipIf(!enabled)('CUT CLUB rewards v2 (discounts, coins and gems) in disposable SQL Server 2022',()=>{
  beforeAll(async()=>{
    pool=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,database:DB,user:'sa',
      password:process.env.CUT_CLUB_REWARD_EPHEMERAL_SA_PASSWORD!,options:{encrypt:false,trustServerCertificate:true},
      pool:{max:12,min:0}}).connect();
    process.env.CUT_CLUB_REWARD_PURCHASE_PRODUCTION='1';
    delete process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED;
    mocked.session.mockResolvedValue({tenantId:tenant,legacyClientId:8,linkStatus:'ACTIVE',accountId:account});
  });
  afterAll(async()=>{await pool?.close();});

  it('needs the migration 050 columns before v2 is ready, and counts only applied referrals as gems',async()=>{
    expect(await productionRewardPoolReady(pool,DB,true)).toBe(true);
    expect(await gems()).toEqual({earned:3,spent:0});
    const bad=await pool.request().query(`SELECT COUNT(*) C FROM sys.check_constraints WHERE name=N'CK_CutClubRewardCommand_Charged'`);
    expect(bad.recordset[0].C).toBe(1);
  });
  it('sells a 50% discount reward for coins only, with no gems spent',async()=>{
    const r=await buy('V2-PURCHASE-KEY-00000000201',201,90,0);
    expect(r).toMatchObject({ok:true,replayed:false,receipt:{itemId:201,coinsCharged:90,balanceAfter:210}});
    if(!r.ok)throw Error();
    expect(r.receipt.gemsCharged).toBeUndefined();
    expect(await state()).toMatchObject({coins:210,vouchers:1,movements:1,commands:1,gemsCharged:0});
    const v=await pool.request().query(`SELECT i.Status,s.ItemType,s.Value,s.ServiceID FROM dbo.TblClientInventory i JOIN dbo.TblLoyaltyStoreItem s ON s.ItemID=i.ItemID WHERE i.InventoryID=${r.receipt.inventoryId}`);
    expect(v.recordset[0]).toMatchObject({Status:'ACTIVE',ItemType:'DISCOUNT_PERCENT',Value:50,ServiceID:22});
  });
  it('charges coins and a gem together, and records the gem on the receipt',async()=>{
    const r=await buy('V2-PURCHASE-KEY-00000000202',202,200,1);
    expect(r).toMatchObject({ok:true,receipt:{coinsCharged:200,balanceAfter:10,gemsCharged:1,gemsAfter:2}});
    expect(await state()).toMatchObject({coins:10,vouchers:2,movements:2,commands:2,gemsCharged:1});
    expect(await gems()).toEqual({earned:3,spent:1});
    const again=await buy('V2-PURCHASE-KEY-00000000202',202,200,1);
    expect(again).toMatchObject({ok:true,replayed:true,receipt:{gemsCharged:1}});
    expect(await buy('V2-PURCHASE-KEY-00000000202',202,200,0)).toEqual({ok:false,reason:'unavailable'});
    expect(await state()).toMatchObject({coins:10,commands:2,gemsCharged:1});
  });
  it('sells a gems-only reward without moving coins or writing a coins ledger row',async()=>{
    const r=await buy('V2-PURCHASE-KEY-00000000203',203,0,2);
    expect(r).toMatchObject({ok:true,receipt:{coinsCharged:0,balanceAfter:10,gemsCharged:2,gemsAfter:0}});
    expect(await state()).toMatchObject({coins:10,vouchers:3,movements:2,commands:3,gemsCharged:3});
  });
  it('refuses a purchase when gems run out, charging nothing',async()=>{
    await pool.request().query(`UPDATE dbo.TblClientLoyalty SET PointsBalance=1000 WHERE ClientID=8`);
    const before=await state();
    expect(await buy('V2-PURCHASE-KEY-00000000204',202,200,1)).toEqual({ok:false,reason:'unavailable'});
    expect(await state()).toEqual(before);
    const stock=await pool.request().query(`SELECT StockQuantity S FROM dbo.TblLoyaltyStoreItem WHERE ItemID=202`);
    expect(stock.recordset[0].S).toBe(2);
  });
  it('gives the gems back when the salon cancels the voucher',async()=>{
    await pool.request().query(`UPDATE i SET Status=N'CANCELLED' FROM dbo.TblClientInventory i
      JOIN dbo.CutClubRewardCommand c ON c.InventoryId=i.InventoryID WHERE c.IdempotencyKey='V2-PURCHASE-KEY-00000000203'`);
    expect(await gems()).toEqual({earned:3,spent:1});
    expect((await buy('V2-PURCHASE-KEY-00000000205',202,200,1)).ok).toBe(true);
    expect(await gems()).toEqual({earned:3,spent:2});
  });
  it('refuses rewards with a bad percent or no price, and gems rewards while v2 is off',async()=>{
    const before=await state();
    expect(await buy('V2-PURCHASE-KEY-00000000206',204,40,0)).toEqual({ok:false,reason:'unavailable'});
    expect(await buy('V2-PURCHASE-KEY-00000000207',206,40,0)).toEqual({ok:false,reason:'unavailable'});
    expect(await buy('V2-PURCHASE-KEY-00000000208',205,0,0)).toEqual({ok:false,reason:'unavailable'});
    // v2 off: a discount reward is not sold at all, and nothing reads the gems price.
    expect(await buy('V2-PURCHASE-KEY-00000000209',201,90,0,false)).toEqual({ok:false,reason:'unavailable'});
    await pool.request().query(`UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=5 WHERE ItemID=203`);
    expect(await buy('V2-PURCHASE-KEY-00000000210',203,0,0,false)).toEqual({ok:false,reason:'unavailable'});
    expect(await state()).toEqual(before);
  });
  it('lets exactly one of many concurrent purchases spend the last gem',async()=>{
    expect(await gems()).toEqual({earned:3,spent:2});
    await pool.request().query(`UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=10 WHERE ItemID=202`);
    const results=await Promise.all(Array.from({length:6},(_,i)=>buy('V2-PURCHASE-RACE-00000000'+i,202,200,1)));
    expect(results.filter(r=>r.ok)).toHaveLength(1);
    expect(await gems()).toEqual({earned:3,spent:3});
  });
  it('rejects a receipt that charges nothing at the database level',async()=>{
    await expect(pool.request().query(`
      INSERT dbo.CutClubRewardCommand(TenantId,CustomerId,BranchId,IdempotencyKey,ItemId,InventoryId,CoinsCharged,BalanceAfter,VoucherCode,GemsCharged)
      SELECT TOP(1) TenantId,CustomerId,BranchId,'V2-ZERO-CHARGE-KEY-000001',ItemId,InventoryId,0,0,'CUT-ZERO-CHARGE',0 FROM dbo.CutClubRewardCommand`)).rejects.toThrow();
  });
});
