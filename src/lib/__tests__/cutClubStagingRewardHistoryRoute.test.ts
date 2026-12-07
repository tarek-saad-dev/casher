import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const fake=vi.hoisted(()=>({pool:vi.fn(),ready:vi.fn(),session:vi.fn(),history:vi.fn()}));
vi.mock('@/lib/db',()=>({getPool:fake.pool}));
vi.mock('@/lib/cut-club/memberOtp',()=>({
  secureBffKey:(v:unknown)=>v==='Bearer test-key',
  cutClubTenant:()=> '413d433e-f36b-1410-8820-009ec495c7e1',
  getCutClubSession:fake.session,
}));
vi.mock('@/lib/cut-club/stagingRewardSqlPort',()=>({
  stageRewardPoolReady:fake.ready,readRecentStageRewardPurchases:fake.history,
}));
import {GET} from '@/app/api/public/cut-club/rewards/purchases/route';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1',accountId='11111111-1111-4111-8111-111111111111',token='A'.repeat(43),pool={};
const req=(query='',key='Bearer test-key',session=token,requestKey?:string)=>new NextRequest('https://example.test/api/public/cut-club/rewards/purchases'+query,
  {headers:{authorization:key,'x-cut-club-session':session,...(requestKey===undefined?{}:{'x-cut-club-request-key':requestKey})}});
describe('staging committed receipt history boundary',()=>{
  beforeEach(()=>{
    vi.stubEnv('CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED','true');
    vi.stubEnv('CUT_CLUB_AUTH_TENANT_CODE','CASHER_BOOT');
    fake.pool.mockReset().mockResolvedValue(pool);fake.ready.mockReset().mockResolvedValue(true);
    fake.session.mockReset().mockResolvedValue({tenantId:tenant,legacyClientId:7,linkStatus:'ACTIVE',accountId});
    fake.history.mockReset().mockResolvedValue([]);
  });
  afterEach(()=>vi.unstubAllEnvs());
  it('requires BFF key, gate and opaque cookie before DB access',async()=>{
    expect((await GET(req('','wrong'))).status).toBe(401);
    expect((await GET(req('?clientId=8'))).status).toBe(400);
    expect((await GET(req('','Bearer test-key','bad'))).status).toBe(401);
    vi.stubEnv('CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED','false');
    expect((await GET(req())).status).toBe(403);
    expect(fake.pool).not.toHaveBeenCalled();
  });
  it('fails closed on non-stage DB before resolving member',async()=>{
    fake.ready.mockResolvedValue(false);
    expect((await GET(req())).status).toBe(503);
    expect(fake.session).not.toHaveBeenCalled();
  });
  it('only reads current active member receipts and keeps response private',async()=>{
    fake.history.mockResolvedValue([{itemId:15,inventoryId:4,coinsCharged:30,balanceAfter:100,createdAtUtc:'2026-12-06T12:00:00.000Z'}]);
    const r=await GET(req());
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(fake.history).toHaveBeenCalledWith(pool,{tenantId:tenant,customerId:7},token,undefined,accountId);
    expect(await r.json()).toEqual({ok:true,receipts:[{itemId:15,inventoryId:4,coinsCharged:30,balanceAfter:100,createdAtUtc:'2026-12-06T12:00:00.000Z'}]});
  });
  it('recovers only one committed owner receipt by exact key; absence stays unconfirmed',async()=>{
    const key='SAFE_REQUEST_KEY_123456789';
    const entry={itemId:15,inventoryId:4,coinsCharged:30,balanceAfter:100,createdAtUtc:'2026-12-06T12:00:00.000Z'};
    expect((await GET(req('','Bearer test-key',token,'short'))).status).toBe(400);
    expect(fake.pool).not.toHaveBeenCalled();
    fake.history.mockResolvedValueOnce([entry]);
    expect(await (await GET(req('','Bearer test-key',token,key))).json()).toEqual({ok:true,status:'COMMITTED',receipt:entry});
    expect(fake.history).toHaveBeenCalledWith(pool,{tenantId:tenant,customerId:7},token,key,accountId);
    expect(await (await GET(req('','Bearer test-key',token,key))).json()).toEqual({ok:true,status:'UNCONFIRMED'});
    fake.history.mockResolvedValueOnce([entry,entry]);
    expect((await GET(req('','Bearer test-key',token,key))).status).toBe(503);
    fake.history.mockResolvedValueOnce(null);
    expect((await GET(req('','Bearer test-key',token,key))).status).toBe(401);
  });
  it('denies lost authorization and never leaks errors',async()=>{
    fake.session.mockResolvedValueOnce({tenantId:tenant,legacyClientId:7,linkStatus:'SUSPENDED'});
    expect((await GET(req())).status).toBe(401);
    expect(fake.history).not.toHaveBeenCalled();
    fake.history.mockResolvedValueOnce(null);
    expect((await GET(req())).status).toBe(401);
    fake.history.mockRejectedValueOnce(Error('private SQL'));
    expect(await (await GET(req())).json()).toEqual({ok:false,code:'REWARD_HISTORY_UNAVAILABLE'});
  });
});
