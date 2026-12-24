import {beforeAll,afterAll,describe,expect,it,vi} from 'vitest';
import mssql from 'mssql';
vi.mock('@/lib/db',async()=>({sql:(await import('mssql')).default}));
const enabled=process.env.CI==='true'&&process.env.CUT_CLUB_REWARD_EPHEMERAL_SQL==='1'&&
  process.env.CUT_CLUB_REWARD_EPHEMERAL_HOST==='127.0.0.1'&&!process.env.DB_SERVER&&!process.env.CLOUD_DB_SERVER;
const mocked=vi.hoisted(()=>({session:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:mocked.session,cutClubTenant:()=>{throw Error('unused');}}));
import {purchaseRewardWithVerifiedSession} from '../cut-club/stagingRewardSettlement';
import {
  productionRewardPoolReady,createProductionSqlRewardPurchasePort,verifyProductionRewardOwnerBranch,lockProductionBoxPrizes,
} from '../cut-club/stagingRewardSqlPort';
import {readProductionBoxes} from '../cut-club/memberRewardsRead';
import {readMysteryBoxAdmin,saveMysteryBox} from '../cut-club/mysteryBoxAdmin';

/** Runs after the 049 and v2 suites on the same disposable database (seeded with migrations 049, 050 and 051). */
const DB='cutclub_prod_disposable';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const account='44444444-4444-4444-8444-444444444444';
let pool:mssql.ConnectionPool;
const open=(idempotencyKey:string,itemId:number,draw:(t:number)=>number,expectedCoins=60,box=true,expectedGems?:number)=>purchaseRewardWithVerifiedSession({
  enabled:true,requirePreparedIntent:false,trustedTenantId:tenant,trustedBranchId:1,
  cookieToken:'C'.repeat(43),nowSeconds:Math.floor(Date.now()/1000),
  itemId,idempotencyKey,expectedCoins,expectedGems,drawIndex:draw,
  stageReady:()=>productionRewardPoolReady(pool,DB,true,box),
  verifyOwnedCustomerAndBranch:owner=>verifyProductionRewardOwnerBranch(pool,owner),
  port:createProductionSqlRewardPurchasePort(pool,DB,true,box),
});
async function state(){
  const r=await pool.request().query(`
    SELECT (SELECT PointsBalance FROM dbo.TblClientLoyalty WHERE ClientID=9) Coins,
      (SELECT COUNT(*) FROM dbo.TblClientInventory WHERE ClientID=9) Vouchers,
      (SELECT COUNT(*) FROM dbo.TblLoyaltyPointLedger WHERE ClientID=9) Movements,
      (SELECT COUNT(*) FROM dbo.CutClubRewardCommand WHERE CustomerId=9) Commands,
      (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=301) Boxes,
      (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=311) S311,
      (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=312) S312,
      (SELECT StockQuantity FROM dbo.TblLoyaltyStoreItem WHERE ItemID=313) S313`);
  const x=r.recordset[0];
  return {coins:Number(x.Coins),vouchers:x.Vouchers,movements:x.Movements,commands:x.Commands,boxes:x.Boxes,s311:x.S311,s312:x.S312,s313:x.S313};
}
async function prizes(box:number){
  const tx=new mssql.Transaction(pool);await tx.begin(mssql.ISOLATION_LEVEL.SERIALIZABLE);
  try{const p=await lockProductionBoxPrizes(tx,{tenantId:tenant},box);await tx.commit();return p;}
  catch(e){await tx.rollback();throw e;}
}
describe.skipIf(!enabled)('CUT CLUB mystery box in disposable SQL Server 2022',()=>{
  beforeAll(async()=>{
    pool=await new mssql.ConnectionPool({server:'127.0.0.1',port:1433,database:DB,user:'sa',
      password:process.env.CUT_CLUB_REWARD_EPHEMERAL_SA_PASSWORD!,options:{encrypt:false,trustServerCertificate:true},
      pool:{max:12,min:0}}).connect();
    process.env.CUT_CLUB_REWARD_PURCHASE_PRODUCTION='1';
    delete process.env.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED;
    mocked.session.mockResolvedValue({tenantId:tenant,legacyClientId:9,linkStatus:'ACTIVE',accountId:account});
  });
  afterAll(async()=>{await pool?.close();});

  it('is ready only with migration 051, and offers only active, in-stock prizes on this tenant\'s services',async()=>{
    expect(await productionRewardPoolReady(pool,DB,true,true)).toBe(true);
    expect(await productionRewardPoolReady(pool,DB,false,true)).toBe(false); // the box needs rewards v2
    const p=await prizes(301);
    expect(p?.map(x=>[x.prizeItemId,x.weight,x.kind,x.discountPercent])).toEqual([
      [311,60,'DISCOUNT_PERCENT',20],[312,30,'DISCOUNT_PERCENT',50],[313,10,'FREE_SERVICE',null]]);
  });
  it('shows the website the box with each prize and its chance, and hides boxes that cannot be sold',async()=>{
    const boxes=await readProductionBoxes(pool,tenant,300,1,true);
    expect(boxes.map(b=>b.id)).toEqual([301,303]);
    expect(boxes[0]).toMatchObject({priceCoins:60,stockState:'available',purchaseAvailable:true,canAfford:true,
      prizes:[{chancePercent:60,discountPercent:20},{chancePercent:30,discountPercent:50},{chancePercent:10,kind:'FREE_SERVICE'}]});
    expect(boxes[1]).toMatchObject({stockState:'out_of_stock',purchaseAvailable:false,prizes:[]});
  });
  it('opens a box: 60 coins, one coins ledger row, a voucher for the prize, box and prize stock down by one',async()=>{
    const before=await state();
    const r=await open('BOX-OPEN-KEY-000000000001',301,()=>65); // lands on the 50% prize
    expect(r).toMatchObject({ok:true,replayed:false,receipt:{itemId:301,coinsCharged:60,balanceAfter:240,prize:{itemId:312,discountPercent:50}}});
    const after=await state();
    expect(after).toMatchObject({coins:240,vouchers:before.vouchers+1,movements:before.movements+1,commands:before.commands+1,
      boxes:3,s312:1,s311:5,s313:1});
    const v=await pool.request().query(`SELECT TOP(1) i.ItemID,i.PurchasePriceCoins,i.Status,i.ExpiresAt,c.ItemId AS BoxId
      FROM dbo.TblClientInventory i JOIN dbo.CutClubRewardCommand c ON c.InventoryId=i.InventoryID WHERE i.ClientID=9 ORDER BY i.InventoryID DESC`);
    expect(v.recordset[0]).toMatchObject({ItemID:312,BoxId:301,Status:'ACTIVE'});
    expect(Number(v.recordset[0].PurchasePriceCoins)).toBe(60);
    // Prize 312 has no expiry of its own, so the box's 14 days apply.
    const days=(new Date(v.recordset[0].ExpiresAt).getTime()-Date.now())/86400000;
    expect(days).toBeGreaterThan(13.9);expect(days).toBeLessThan(14.1);
  });
  it('replays the same key with the same prize, reading it back from the voucher, and never charges twice',async()=>{
    const before=await state();
    const r=await open('BOX-OPEN-KEY-000000000001',301,()=>0);
    expect(r).toMatchObject({ok:true,replayed:true,receipt:{itemId:301,prize:{itemId:312,nameAr:'خصم 50% على الفيد',kind:'DISCOUNT_PERCENT',discountPercent:50}}});
    expect(await state()).toEqual(before);
  });
  it('lets two openings race for the last free protein and gives it to only one of them',async()=>{
    const last=(t:number)=>t-1; // always the last prize in stock: the protein while it lasts
    const [a,b]=await Promise.all([open('BOX-OPEN-KEY-000000000002',301,last),open('BOX-OPEN-KEY-000000000003',301,last)]);
    const got=[a,b].filter(r=>r.ok).map(r=>r.ok?r.receipt.prize?.itemId:null);
    expect(got.filter(x=>x===313).length).toBeLessThanOrEqual(1);
    const s=await state();
    expect(s.s313).toBe(0);
    expect(s.coins).toBe(240-60*got.length);
    expect(s.boxes).toBe(3-got.length);
  });
  it('refuses the box with the switch off, a gems-priced box, a box with no prize and a wrong price, charging nothing',async()=>{
    const before=await state();
    expect(await open('BOX-OPEN-KEY-000000000010',301,()=>0,60,false)).toEqual({ok:false,reason:'unavailable'});
    expect(await open('BOX-OPEN-KEY-000000000011',302,()=>0,60,true,1)).toEqual({ok:false,reason:'unavailable'});
    expect(await open('BOX-OPEN-KEY-000000000012',303,()=>0)).toEqual({ok:false,reason:'unavailable'});
    expect(await open('BOX-OPEN-KEY-000000000013',301,()=>0,50)).toEqual({ok:false,reason:'unavailable'});
    expect(await state()).toEqual(before);
  });
  it('rolls back the box and prize stock when the draw fails',async()=>{
    const before=await state();
    expect(await open('BOX-OPEN-KEY-000000000020',301,()=>{throw Error('rng');})).toEqual({ok:false,reason:'unavailable'});
    expect(await state()).toEqual(before);
  });
  it('a prize-only reward priced 0 is never sold on its own',async()=>{
    const before=await state();
    expect(await open('BOX-OPEN-KEY-000000000030',311,()=>0,0)).toEqual({ok:false,reason:'unavailable'});
    expect(await state()).toEqual(before);
  });
  it('the admin page saves a box with its prizes, switches removed prizes off, and lists the openings',async()=>{
    const saved=await saveMysteryBox(pool,tenant,{nameAr:'صندوق الجمعة',nameEn:'Friday box',descriptionAr:'',priceCoins:80,
      stockQuantity:10,expiresAfterDays:7,isActive:true,prizes:[{rewardItemId:311,weight:70},{rewardItemId:312,weight:30}]});
    expect(saved.ok).toBe(true);
    if(!saved.ok)throw Error();
    const edited=await saveMysteryBox(pool,tenant,{nameAr:'صندوق الجمعة',nameEn:'Friday box',priceCoins:80,stockQuantity:10,
      expiresAfterDays:7,isActive:true,prizes:[{rewardItemId:311,weight:90}]},saved.boxId);
    expect(edited).toEqual({ok:true,boxId:saved.boxId});
    const rows=await pool.request().input('b',mssql.Int,saved.boxId).query(`SELECT RewardItemID,ProbabilityWeight,IsActive FROM dbo.TblMysteryBoxReward WHERE BoxItemID=@b ORDER BY RewardItemID`);
    expect(rows.recordset).toEqual([{RewardItemID:311,ProbabilityWeight:90,IsActive:true},{RewardItemID:312,ProbabilityWeight:30,IsActive:false}]);
    // Refusals: an inactive reward, a reward on another tenant's service, a gems price on the box.
    expect(await saveMysteryBox(pool,tenant,{nameAr:'x',nameEn:'x',priceCoins:80,stockQuantity:1,isActive:true,prizes:[{rewardItemId:314,weight:1}]})).toMatchObject({ok:false,status:400});
    expect(await saveMysteryBox(pool,tenant,{nameAr:'x',nameEn:'x',priceCoins:80,stockQuantity:1,isActive:true,prizes:[{rewardItemId:315,weight:1}]})).toMatchObject({ok:false,status:400});
    expect(await saveMysteryBox(pool,tenant,{nameAr:'x',nameEn:'x',priceCoins:0,stockQuantity:1,isActive:true,prizes:[{rewardItemId:311,weight:1}]})).toMatchObject({ok:false,status:400});
    const view=await readMysteryBoxAdmin(pool,tenant);
    expect(view.schemaReady).toBe(true);
    const box=view.boxes.find(b=>b.id===301)!;
    expect(box.openings).toBeGreaterThanOrEqual(2);
    expect(box.prizes.find(p=>p.rewardItemId===312)?.openings).toBeGreaterThanOrEqual(1);
    expect(box.prizes.find(p=>p.rewardItemId===314)?.drawable).toBe(false);
    expect(view.openings.length).toBe(box.openings);
    expect(view.eligiblePrizes.map(e=>e.itemId)).not.toContain(314);
    expect(view.eligiblePrizes.map(e=>e.itemId)).not.toContain(315);
    expect(view.boxes.find(b=>b.id===saved.boxId)).toMatchObject({priceCoins:80,stockQuantity:10,isActive:true});
  });
});
