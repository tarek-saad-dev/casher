import {afterEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const db=vi.hoisted(()=>({getPool:vi.fn()}));
vi.mock('@/lib/db',()=>({getPool:db.getPool}));
import {POST,OPTIONS} from '@/app/api/public/client/loyalty/rewards/[rewardId]/redeem/route';
const endpoint='https://ops.example.test/api/public/client/loyalty/rewards/1/redeem';
const invoke=POST as unknown as (request:NextRequest,context:{params:Promise<{rewardId:string}>})=>Promise<Response>;
const params={params:Promise.resolve({rewardId:'1'})};
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
describe('retired public loyalty redeem route',()=>{
 it.each([undefined,'false','true'])('denies legacy clientId requests with member flag %s',async(flag)=>{
  vi.stubEnv('CUT_CLUB_MEMBER_WALLET_ENABLED',flag);
  const r=await invoke(new NextRequest(endpoint+'?clientId=123',{method:'POST',body:JSON.stringify({confirm:true})}),params);
  expect(r.status).toBe(403);
  expect(await r.json()).toEqual({ok:false,code:'CUT_CLUB_VERIFIED_SESSION_REQUIRED'});
  expect(r.headers.get('cache-control')).toContain('no-store');
  expect(r.headers.get('access-control-allow-origin')).toBeNull();
  expect(db.getPool).not.toHaveBeenCalled();
 });
 it('does not parse body or trust a supplied session or authorization header',async()=>{
  const r=await invoke(new NextRequest(endpoint,{method:'POST',headers:{authorization:'Bearer invalid','x-cut-club-session':'invalid'},body:'not JSON'}),params);
  expect(r.status).toBe(403);expect(db.getPool).not.toHaveBeenCalled();
 });
 it('denies cross-origin preflight without CORS',async()=>{
  const r=await OPTIONS();expect(r.status).toBe(403);
  expect(r.headers.get('access-control-allow-origin')).toBeNull();
  expect(db.getPool).not.toHaveBeenCalled();
 });
});
