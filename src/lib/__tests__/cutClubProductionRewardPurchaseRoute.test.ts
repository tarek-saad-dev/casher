import {beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
vi.mock('server-only',()=>({}));
const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
const fake=vi.hoisted(()=>({purchase:vi.fn(),pool:vi.fn(),prodReady:vi.fn(),prodOwner:vi.fn(),stageReady:vi.fn(),prodPort:vi.fn(()=>({kind:'production'}))}));
vi.mock('@/lib/cut-club/memberOtp',()=>({
  secureBffKey:(auth:string|null)=>auth==='Bearer trusted-test-key',
  cutClubTenant:()=>tenant,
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
    for(const k of [...Object.keys(production),'CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED','CUT_CLUB_STAGING_REWARD_INTENT_ENABLED'])delete process.env[k];
    for(const f of Object.values(fake))f.mockClear();
    fake.purchase.mockReset();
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
    expect(fake.prodPort).toHaveBeenCalledWith({pool:true},'last132');
    await call.stageReady();
    expect(fake.prodReady).toHaveBeenCalledWith({pool:true},'last132');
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
});
