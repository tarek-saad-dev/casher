import {NextRequest,NextResponse} from 'next/server';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {POST} from './route';
import {DraftError} from '@/lib/referrals/programDraftContract';
const mock=vi.hoisted(()=>({auth:vi.fn(),enabled:vi.fn(),read:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requirePageAccess:mock.auth,isAuthResult:(v:unknown)=>!(v instanceof Response)}));
vi.mock('@/lib/referrals/dynamicPosPreviewService',()=>({dynamicPosPreviewEnabled:mock.enabled,readDynamicPosPreview:mock.read}));
const cart={clientId:7,code:'cut-0123456789abcdef01234567',items:[{proId:9,sPrice:200,qty:1,bonus:0}]};
function request(raw:unknown=cart,headers:Record<string,string>={}){
 return new NextRequest('https://ops.test/api/pos/referrals/dynamic-preview',{method:'POST',headers:{origin:'https://ops.test','content-type':'application/json',...headers},body:JSON.stringify(raw)});
}
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv('REFERRAL_POS_PREVIEW_ORIGIN','https://ops.test');
 mock.auth.mockResolvedValue({tenantId:'session-tenant',activeBranchId:2});mock.enabled.mockReturnValue(true);
 mock.read.mockResolvedValue({kind:'MATCH',previewOnly:true,financiallyEnabled:false,checkoutAvailable:false,payableMinor:13000});});
afterEach(()=>vi.unstubAllEnvs());
describe('staff-only dynamic POS diagnostic route',()=>{
 it('rejects unauthenticated and default-disabled requests before lookup',async()=>{
  mock.auth.mockResolvedValueOnce(NextResponse.json({}, {status:401}));
  expect((await POST(request())).status).toBe(401);
  mock.enabled.mockReturnValue(false);
  expect((await POST(request())).status).toBe(503);
  expect(mock.read).not.toHaveBeenCalled();
 });
 it('binds staff tenant and active branch, never offers a payable checkout',async()=>{
  const response=await POST(request());
  expect(mock.auth).toHaveBeenCalledWith('/income/pos');
  expect(mock.read).toHaveBeenCalledWith({tenantId:'session-tenant',branchId:2,clientId:7,code:cart.code.toUpperCase(),lines:cart.items});
  expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toMatchObject({ok:true,previewOnly:true,financiallyEnabled:false,checkoutAvailable:false});
 });
 it('denies foreign origin and cross-site, non-JSON and missing explicit production origin',async()=>{
  const deniedHeaders:Record<string,string>[]=[{origin:'https://other.test'},{'sec-fetch-site':'cross-site'},{'content-type':'text/plain'}];
  for(const headers of deniedHeaders)expect((await POST(request(cart,headers))).status).toBe(403);
  vi.stubEnv('NODE_ENV','production');vi.stubEnv('REFERRAL_POS_PREVIEW_ORIGIN','');
  expect((await POST(request())).status).toBe(403);
  expect(mock.read).not.toHaveBeenCalled();
 });
 it('rejects injected tenant, branch, segment, program and price overrides and oversize body',async()=>{
  for(const raw of [{...cart,tenantId:'other'},{...cart,branchId:3},{...cart,programId:'x'},{...cart,referrerSegments:['VIP']},
    {...cart,items:[{...cart.items[0],discountPercent:35}]},{...cart,items:[{...cart.items[0],sPrice:1.001}]},{...cart,items:[]}]){
   expect((await POST(request(raw))).status).toBe(400);
  }
  expect((await POST(request({...cart,code:'a'.repeat(25000)}))).status).toBe(413);
  expect(mock.read).not.toHaveBeenCalled();
 });
 it('maps known failures and hides database error details',async()=>{
  mock.read.mockRejectedValueOnce(new DraftError('SELECTION_NOT_ELIGIBLE',409));
  expect(await (await POST(request())).json()).toEqual({ok:false,code:'SELECTION_NOT_ELIGIBLE'});
  mock.read.mockRejectedValueOnce(Error('internal SQL detail'));
  const response=await POST(request());expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ok:false,code:'DYNAMIC_PREVIEW_UNAVAILABLE'});
 });
});
