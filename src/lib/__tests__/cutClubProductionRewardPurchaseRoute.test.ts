import {beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
vi.mock('server-only',()=>({}));
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const fake=vi.hoisted(()=>({maySpend:vi.fn(async()=>true),purchase:vi.fn(),pool:vi.fn(),prodReady:vi.fn(),prodOwner:vi.fn(),stageReady:vi.fn(),prodPort:vi.fn(()=>({kind:'production'}))}));
vi.mock('@/lib/cut-club/memberOtp',()=>({
  secureBffKey:(auth:string|null)=>auth==='Bearer trusted-test-key',
  cutClubTenant:()=>tenant,
  cutClubSessionMaySpend:fake.maySpend,
  ClubAuthError:class ClubAuthError extends Error{constructor(public code:string,public status:number){super(code);}},
}));
vi.mock('@/lib/db',()=>({getPool:fake.pool,sql:{UniqueIdentifier:'uuid',Int:'int'}}));
vi.mock('@/lib/cut-club/stagingRewardSettlement',()=>({purchaseRewardWithVerifiedSession:fake.purchase}));
vi.mock('@/lib/cut-club/stagingRewardSqlPort',()=>({
  stageRewardPoolReady:fake.stageReady,createStageSqlRewardPurchasePort:()=>({kind:'staging'}),
  productionRewardPoolReady:fake.prodReady,verifyProductionRewardOwnerBranch:fake.prodOwner,
  createProductionSqlRewardPurchasePort:fake.prodPort,
}));
import {POST} from '@/app/api/public/cut-club/rewards/purchase/route';

const submit=(body:unknown,session='S'.repeat(43))=>POST(new NextRequest(
  'https://ops.cutsaloon.com/api/public/cut-club/rewards/purchase',{
    method:'POST',
    headers:{'content-type':'application/json',Authorization:'Bearer trusted-test-key','x-cut-club-session':session},
    body:JSON.stringify(body),
  }));
const valid={itemId:15,expectedCoins:200,idempotencyKey:'0f8c3a9e-7d41-4f0b-9a55-2c6e1b7d9a10'};
const production={
  CUT_CLUB_REWARD_PURCHASE_PRODUCTION:'1',CUT_CLUB_REWARD_PURCHASE_PRODUCTION_DB:'last132',
  CUT_CLUB_REWARD_PURCHASE_PRODUCTION_BRANCH_ID:'1',CUT_CLUB_REWARD_PURCHASE_PRODUCTION_SCOPES:`${tenant}:1,${tenant}:3`,
};
describe('CUT CLUB production website reward purchase',()=>{
  beforeEach(()=>{
    for(const k of [...Object.keys(production),'CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED','CUT_CLUB_STAGING_REWARD_INTENT_ENABLED','CUT_CLUB_REWARD_PRICING_V2_ENABLED','CUT_CLUB_MYSTERY_BOX_ENABLED'])delete process.env[k];
    for(const f of Object.values(fake))f.mockClear();
    fake.purchase.mockReset();
    fake.maySpend.mockReset();fake.maySpend.mockResolvedValue(true);
  });
  it('stays switched off without the production switch',async()=>{
    const r=await submit(valid);
    expect(r.status).toBe(403);
    expect(fake.purchase).not.toHaveBeenCalled();
  });
  it('spends through the production port, server branch and verified session only',async()=>{
    Object.assign(process.env,production);
    fake.pool.mockResolvedValue({pool:true});
    fake.purchase.mockResolvedValue({ok:true,replayed:false,receipt:{itemId:15,inventoryId:7,coinsCharged:200,balanceAfter:50,voucherCode:'CUT-'+'A'.repeat(40)}});
    const r=await submit(valid);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ok:true,receipt:{itemId:15,balanceAfter:50}});
    const call=fake.purchase.mock.calls[0][0];
    expect(call).toMatchObject({enabled:true,requirePreparedIntent:false,trustedTenantId:tenant,trustedBranchId:1,
      cookieToken:'S'.repeat(43),itemId:15,expectedCoins:200,idempotencyKey:valid.idempotencyKey});
    expect(fake.prodPort).toHaveBeenCalledWith({pool:true},'last132',false,false);
    await call.stageReady();
    expect(fake.prodReady).toHaveBeenCalledWith({pool:true},'last132',false,false);
    expect(fake.stageReady).not.toHaveBeenCalled();
  });
  it('rejects browser customer, branch or price fields before SQL',async()=>{
    Object.assign(process.env,production);
    for(const body of [{...valid,clientId:9},{...valid,branchId:3},{...valid,priceCoins:1},{...valid,itemId:0},{...valid,itemId:'15'},{...valid,expectedCoins:0},{...valid,idempotencyKey:'x'}]){
      expect((await submit(body)).status).toBe(400);
    }
    expect(fake.pool).not.toHaveBeenCalled();
    expect(fake.purchase).not.toHaveBeenCalled();
  });
  it('answers a refused purchase (no stock, low balance, changed price) with 409 and no detail',async()=>{
    Object.assign(process.env,production);
    fake.pool.mockResolvedValue({});
    fake.purchase.mockResolvedValue({ok:false,reason:'unavailable'});
    const r=await submit(valid);
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ok:false,code:'REWARD_PURCHASE_UNAVAILABLE'});
  });
  it('never treats the staging database as production',async()=>{
    Object.assign(process.env,production,{CUT_CLUB_REWARD_PURCHASE_PRODUCTION_DB:'last132_agent'});
    expect((await submit(valid)).status).toBe(403);
    expect(fake.purchase).not.toHaveBeenCalled();
  });
  it('refuses a gems price while rewards v2 is off',async()=>{
    Object.assign(process.env,production);
    expect((await submit({...valid,expectedGems:1})).status).toBe(400);
    expect(fake.purchase).not.toHaveBeenCalled();
  });
  it('with rewards v2 on, passes the agreed gems price through and accepts a gems-only reward',async()=>{
    Object.assign(process.env,production,{CUT_CLUB_REWARD_PRICING_V2_ENABLED:'true'});
    fake.pool.mockResolvedValue({pool:true});
    fake.purchase.mockResolvedValue({ok:true,replayed:false,receipt:{itemId:15,inventoryId:7,coinsCharged:0,balanceAfter:50,
      voucherCode:'CUT-'+'A'.repeat(40),gemsCharged:2,gemsAfter:1}});
    const r=await submit({...valid,expectedCoins:0,expectedGems:2});
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({receipt:{gemsCharged:2,gemsAfter:1}});
    expect(fake.purchase.mock.calls[0][0]).toMatchObject({expectedCoins:0,expectedGems:2});
    expect(fake.prodPort).toHaveBeenCalledWith({pool:true},'last132',true,false);
    await fake.purchase.mock.calls[0][0].stageReady();
    expect(fake.prodReady).toHaveBeenCalledWith({pool:true},'last132',true,false);
    // Coins-only bodies stay valid and carry no gems price.
    await submit(valid);
    expect(fake.purchase.mock.calls[1][0].expectedGems).toBeUndefined();
  });
  it('with the mystery box on, opens a box through the same coins-only path and returns the prize',async()=>{
    Object.assign(process.env,production,{CUT_CLUB_REWARD_PRICING_V2_ENABLED:'true',CUT_CLUB_MYSTERY_BOX_ENABLED:'true'});
    fake.pool.mockResolvedValue({pool:true});
    fake.purchase.mockResolvedValue({ok:true,replayed:false,receipt:{itemId:15,inventoryId:9,coinsCharged:60,balanceAfter:40,
      voucherCode:'CUT-'+'B'.repeat(40),prize:{itemId:31,nameAr:'خصم 20% على الفيد',kind:'DISCOUNT_PERCENT',discountPercent:20}}});
    const r=await submit({...valid,expectedCoins:60});
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({receipt:{prize:{itemId:31,discountPercent:20}}});
    expect(fake.prodPort).toHaveBeenCalledWith({pool:true},'last132',true,true);
    await fake.purchase.mock.calls[0][0].stageReady();
    expect(fake.prodReady).toHaveBeenCalledWith({pool:true},'last132',true,true);
  });
  it('the mystery box flag alone does nothing while rewards v2 is off',async()=>{
    Object.assign(process.env,production,{CUT_CLUB_REWARD_PRICING_V2_ENABLED:'false',CUT_CLUB_MYSTERY_BOX_ENABLED:'true'});
    fake.pool.mockResolvedValue({pool:true});
    fake.purchase.mockResolvedValue({ok:false,reason:'unavailable'});
    await submit(valid);
    expect(fake.prodPort).toHaveBeenCalledWith({pool:true},'last132',false,false);
  });
  it('with rewards v2 on, still refuses free, fractional or oversized gems prices before SQL',async()=>{
    Object.assign(process.env,production,{CUT_CLUB_REWARD_PRICING_V2_ENABLED:'true'});
    for(const body of [{...valid,expectedCoins:0,expectedGems:0},{...valid,expectedGems:1.5},{...valid,expectedGems:-1},
      {...valid,expectedGems:1001},{...valid,expectedGems:'1'},{...valid,expectedCoins:-5,expectedGems:1}]){
      expect((await submit(body)).status).toBe(400);
    }
    expect(fake.purchase).not.toHaveBeenCalled();
  });
  it('asks for a fresh WhatsApp code when the last one is older than 30 days, and spends nothing',async()=>{
    Object.assign(process.env,production);
    fake.maySpend.mockResolvedValue(false);
    const r=await submit(valid);
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ok:false,code:'RECENT_OTP_REQUIRED'});
    expect(fake.purchase).not.toHaveBeenCalled();
  });
});
