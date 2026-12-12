import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const fake=vi.hoisted(()=>({pool:vi.fn(),session:vi.fn(),ready:vi.fn(),manage:vi.fn(),scope:vi.fn(),owner:vi.fn()}));
vi.mock('@/lib/db',()=>({getPool:fake.pool}));
vi.mock('@/lib/cut-club/memberOtp',()=>({secureBffKey:(v:unknown)=>v==='Bearer fixture',getCutClubSession:fake.session}));
vi.mock('@/lib/cut-club/stagingRewardSqlPort',()=>({stageRewardPoolReady:fake.ready,manageStageRewardIntent:fake.manage}));
vi.mock('@/lib/cut-club/stagingRewardScope',()=>({approvedStageRewardScope:fake.scope,verifyStageRewardOwnerBranch:fake.owner}));
import {GET,POST} from '@/app/api/public/cut-club/rewards/intent/route';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1',accountId='11111111-1111-4111-8111-111111111111',token='A'.repeat(43);
const key='SAFE_REQUEST_KEY_123456789';
const req=(body?:unknown,auth='Bearer fixture',session=token,query='')=>new NextRequest('https://example.test/api/public/cut-club/rewards/intent'+query,{
  method:body===undefined?'GET':'POST',headers:{authorization:auth,'x-cut-club-session':session,'content-type':'application/json'},
  ...(body===undefined?{}:{body:JSON.stringify(body)}),
});
describe('staged reward intent route boundary',()=>{
  beforeEach(()=>{
    vi.stubEnv('CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED','true');vi.stubEnv('CUT_CLUB_STAGING_REWARD_INTENT_ENABLED','true');
    fake.pool.mockReset().mockResolvedValue({});fake.scope.mockReset().mockReturnValue({tenant,branchId:1});
    fake.ready.mockReset().mockResolvedValue(true);fake.owner.mockReset().mockResolvedValue(true);
    fake.session.mockReset().mockResolvedValue({tenantId:tenant,legacyClientId:7,accountId,linkStatus:'ACTIVE'});
    fake.manage.mockReset().mockResolvedValue({status:'NONE'});
  });
  afterEach(()=>vi.unstubAllEnvs());
  it('requires BFF, flags, cookie and bounded exact action without any browser identity',async()=>{
    expect((await GET(req(undefined,'wrong'))).status).toBe(401);
    expect((await GET(req(undefined,'Bearer fixture','bad'))).status).toBe(401);
    expect((await GET(req(undefined,'Bearer fixture',token,'?clientId=7'))).status).toBe(400);
    for(const body of [{action:'prepare',itemId:15,expectedCoins:20,customerId:7},{action:'prepare',itemId:15,expectedCoins:0},{action:'cancel',requestKey:'short'},{action:'acknowledge',requestKey:key+'A'.repeat(1100)}])
      expect((await POST(req(body))).status).toBe(400);
    vi.stubEnv('CUT_CLUB_STAGING_REWARD_INTENT_ENABLED','false');
    expect((await GET(req())).status).toBe(403);
    expect(fake.pool).not.toHaveBeenCalled();
  });
  it('uses verified current account and approved branch only; reads are private',async()=>{
    const result=await GET(req());
    expect(result.status).toBe(200);expect(result.headers.get('cache-control')).toContain('no-store');
    expect(await result.json()).toEqual({ok:true,intent:{status:'NONE'}});
    expect(fake.manage).toHaveBeenCalledWith({}, {tenantId:tenant,branchId:1,customerId:7,accountId},token,{kind:'read'});
    const prepared={status:'PENDING',requestKey:key,itemId:15,expectedCoins:20,consentExpiresAtUtc:'2026-12-07T02:00:00.000Z'};
    fake.manage.mockResolvedValueOnce(prepared);
    expect(await (await POST(req({action:'prepare',itemId:15,expectedCoins:20}))).json()).toEqual({ok:true,intent:prepared});
    expect(fake.manage).toHaveBeenLastCalledWith({}, {tenantId:tenant,branchId:1,customerId:7,accountId},token,{kind:'prepare',consent:{itemId:15,expectedCoins:20}});
    fake.manage.mockResolvedValueOnce({status:'CANCELLED'});
    expect(await (await POST(req({action:'cancel',requestKey:key}))).json()).toEqual({ok:true,intent:{status:'CANCELLED'}});
    fake.manage.mockResolvedValueOnce(null);
    expect((await POST(req({action:'acknowledge',requestKey:key}))).status).toBe(409);
  });
  it('denies nonstaging context, stale session and unapproved branch before service',async()=>{
    fake.ready.mockResolvedValueOnce(false);expect((await GET(req())).status).toBe(503);
    expect(fake.session).not.toHaveBeenCalled();
    fake.session.mockResolvedValueOnce({tenantId:tenant,legacyClientId:7,accountId,linkStatus:'SUSPENDED'});
    expect((await GET(req())).status).toBe(401);
    fake.owner.mockResolvedValueOnce(false);expect((await GET(req())).status).toBe(403);
    expect(fake.manage).not.toHaveBeenCalled();
  });
});
