import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const mock=vi.hoisted(()=>({pool:vi.fn(),ready:vi.fn(),session:vi.fn(),reveal:vi.fn()}));
vi.mock('@/lib/db',()=>({getPool:mock.pool}));
vi.mock('@/lib/cut-club/memberOtp',()=>({secureBffKey:(v:unknown)=>v==='Bearer fixture',cutClubTenant:()=> '413d433e-f36b-1410-8820-009ec495c7e1',getCutClubSession:mock.session}));
vi.mock('@/lib/cut-club/stagingRewardSqlPort',()=>({stageRewardPoolReady:mock.ready,revealStageRewardVoucher:mock.reveal}));
import {GET} from '@/app/api/public/cut-club/rewards/voucher/route';
const tenant='413d433e-f36b-1410-8820-009ec495c7e1',accountId='11111111-1111-4111-8111-111111111111',token='A'.repeat(43);
const request=(id='4',auth='Bearer fixture',session=token,query='')=>new NextRequest('https://example.test/api/public/cut-club/rewards/voucher'+query,{headers:{authorization:auth,'x-cut-club-session':session,'x-cut-club-inventory-id':id}});
describe('explicit reward voucher route',()=>{
  beforeEach(()=>{
    vi.stubEnv('CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED','true');
    vi.stubEnv('CUT_CLUB_STAGING_REWARD_INTENT_ENABLED','true');
    vi.stubEnv('CUT_CLUB_AUTH_TENANT_CODE','CASHER_BOOT');
    mock.pool.mockReset().mockResolvedValue({});mock.ready.mockReset().mockResolvedValue(true);
    mock.session.mockReset().mockResolvedValue({tenantId:tenant,accountId,legacyClientId:7,linkStatus:'ACTIVE'});
    mock.reveal.mockReset().mockResolvedValue(null);
  });
  afterEach(()=>vi.unstubAllEnvs());
  it('rejects untrusted, invalid, nonstage and disabled requests before revealing',async()=>{
    expect((await GET(request('4','bad'))).status).toBe(401);
    expect((await GET(request('4','Bearer fixture','bad'))).status).toBe(401);
    expect((await GET(request('4','Bearer fixture',token,'?accountId=1'))).status).toBe(400);
    for(const id of ['0','-1','1.5','2147483648','01'])expect((await GET(request(id))).status).toBe(400);
    vi.stubEnv('CUT_CLUB_STAGING_REWARD_INTENT_ENABLED','false');
    expect((await GET(request())).status).toBe(403);expect(mock.pool).not.toHaveBeenCalled();
    vi.stubEnv('CUT_CLUB_STAGING_REWARD_INTENT_ENABLED','true');
    mock.ready.mockResolvedValueOnce(false);
    expect((await GET(request())).status).toBe(503);expect(mock.session).not.toHaveBeenCalled();
  });
  it('uses verified original account scope, returns private code or generic unavailable',async()=>{
    const voucher={inventoryId:4,voucherCode:'CUT-'+'A'.repeat(40)};
    mock.reveal.mockResolvedValueOnce(voucher);
    const response=await GET(request());expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ok:true,voucher});
    expect(mock.reveal).toHaveBeenCalledWith({}, {tenantId:tenant,customerId:7,accountId},token,4);
    expect((await GET(request())).status).toBe(404);
    mock.session.mockResolvedValueOnce({tenantId:tenant,legacyClientId:7,linkStatus:'ACTIVE'});
    expect((await GET(request())).status).toBe(401);
    mock.reveal.mockRejectedValueOnce(Error('private SQL error'));
    expect(await (await GET(request())).json()).toEqual({ok:false,code:'VOUCHER_UNAVAILABLE'});
  });
});
