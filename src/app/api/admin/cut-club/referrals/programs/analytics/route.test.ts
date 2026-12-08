import {NextRequest,NextResponse} from 'next/server';
import {beforeEach,describe,it,expect,vi} from 'vitest';
import {GET} from './route';
import {DraftError} from '@/lib/referrals/programDraftContract';
const mock=vi.hoisted(()=>({auth:vi.fn(),enabled:vi.fn(),read:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requireAdmin:mock.auth,isAuthResult:(v:unknown)=>!(v instanceof Response)}));
vi.mock('@/lib/referrals/programAnalyticsAdmin',()=>({programAnalyticsEnabled:mock.enabled,readAdminReferralProgramAnalytics:mock.read}));
const id='12345678-1234-1234-1234-123456789abc';
const req=(q='programId='+id+'&month=2026-12')=>new NextRequest('https://ops.test/api/admin/cut-club/referrals/programs/analytics?'+q);
beforeEach(()=>{vi.resetAllMocks();mock.auth.mockResolvedValue({tenantId:'tenant',userId:7});mock.enabled.mockReturnValue(true);});
describe('program analytics admin endpoint',()=>{
 it('denies unauthorized and disabled requests before reading',async()=>{
  mock.auth.mockResolvedValueOnce(NextResponse.json({}, {status:403}));
  expect((await GET(req())).status).toBe(403);
  mock.enabled.mockReturnValue(false);expect((await GET(req())).status).toBe(503);expect(mock.read).not.toHaveBeenCalled();
 });
 it('uses authenticated tenant, exact month and no-store',async()=>{
  const report={programId:id,monthKey:'2026-12',grossClaims:0,groups:[],financiallyEnabled:false};
  mock.read.mockResolvedValue(report);const res=await GET(req());
  expect(await res.json()).toEqual({ok:true,report});expect(mock.read).toHaveBeenCalledWith('tenant',id,'2026-12');
  expect(res.headers.get('cache-control')).toBe('private, no-store');
 });
 it.each(['month=2026-12','programId='+id+'&month=2026-13','programId='+id+'&month=0000-12','programId='+id+'&month=2026-12&tenantId=foreign','programId='+id+'&month=2026-12&month=2026-11'])('rejects invalid query %s',async(q)=>{
  expect((await GET(req(q))).status).toBe(400);expect(mock.read).not.toHaveBeenCalled();
 });
 it('does not reveal foreign program or SQL details',async()=>{
  mock.read.mockRejectedValueOnce(new DraftError('ANALYTICS_PROGRAM_NOT_FOUND',404));
  expect((await GET(req())).status).toBe(404);
  mock.read.mockRejectedValueOnce(Error('private SQL details'));
  expect(await (await GET(req())).json()).toEqual({ok:false,code:'ANALYTICS_UNAVAILABLE'});
 });
});
