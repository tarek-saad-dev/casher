import {NextRequest,NextResponse} from 'next/server';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {POST} from './route';
import {DraftError} from '@/lib/referrals/programDraftContract';
import {matchesDynamicReferralFinancialQuote,parseDisposableDynamicCheckoutResponse,parseDynamicReferralReadPreview,parseStagingVoucherPilotResponse} from '@/lib/referrals/dynamicPosPreviewContract';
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

describe('exact dynamic referral financial quote binding',()=>{
 const quote={programId:'11111111-1111-4111-8111-111111111111',version:1,lifecycleRevision:2,
  friendDiscountBps:3500,grandTotalMinor:13000,unit:'COINS',awardUnits:2000,monthKey:'2026-12'};
 it('accepts only the exact fresh quote, with no additional keys',()=>{
  expect(matchesDynamicReferralFinancialQuote(quote,{...quote})).toBe(true);
  expect(matchesDynamicReferralFinancialQuote(quote,{...quote,customerId:7})).toBe(false);
  expect(matchesDynamicReferralFinancialQuote(quote,Object.assign(Object.create({programId:quote.programId}),{...quote}))).toBe(false);
  expect(matchesDynamicReferralFinancialQuote(quote,Object.assign([],{...quote}))).toBe(false);
  expect(matchesDynamicReferralFinancialQuote(quote,null)).toBe(false);
  expect(matchesDynamicReferralFinancialQuote(quote,{...quote,[Symbol('extra')]:true})).toBe(false);
 });
 it.each(Object.keys(quote))('rejects tampered or missing %s',key=>{
  expect(matchesDynamicReferralFinancialQuote(quote,{...quote,[key]:'tampered'})).toBe(false);
  const partial:Record<string,unknown>={...quote};delete partial[key];
  expect(matchesDynamicReferralFinancialQuote(quote,partial)).toBe(false);
 });
});

describe('disposable dynamic POS client admission',()=>{
 const quote={programId:'11111111-1111-4111-8111-111111111111',version:1,lifecycleRevision:2,
  friendDiscountBps:4000,grandTotalMinor:12000,unit:'VOUCHER_BPS',awardUnits:3000,monthKey:'2026-12'};
 const response={ok:true,kind:'MATCH',checkoutAvailable:true,disposableCheckout:true,
  programId:quote.programId,version:1,lifecycleRevision:2,friendDiscountBps:4000,
  subtotalMinor:20000,discountMinor:8000,payableMinor:12000,quote};
 it('accepts exact admitted quote',()=>expect(parseDisposableDynamicCheckoutResponse(response)).toEqual(quote));
 it('separates synthetic staging voucher admission from disposable and ordinary read-only responses',()=>{
  const {disposableCheckout,...base}=response;expect(disposableCheckout).toBe(true);
  const pilot={...base,previewOnly:true,financiallyEnabled:false,stagingVoucherPilot:true};
  expect(parseStagingVoucherPilotResponse(pilot)).toEqual(quote);
  expect(parseDisposableDynamicCheckoutResponse(pilot)).toBeNull();
  expect(parseStagingVoucherPilotResponse(response)).toBeNull();
  for(const invalid of [{...pilot,disposableCheckout:true},{...pilot,quote:{...quote,unit:'COINS'}},{...pilot,quote:{...quote,unit:'CREDIT_MINOR'}},{...pilot,checkoutAvailable:false},{...pilot,financiallyEnabled:true}])expect(parseStagingVoucherPilotResponse(invalid)).toBeNull();
 });
 it.each(['COINS','CREDIT_MINOR'])('accepts server-admitted %s awards',unit=>{
  const award={...quote,unit,awardUnits:250};expect(parseDisposableDynamicCheckoutResponse({...response,quote:award})).toEqual(award);
 });
 it.each([
  {...response,checkoutAvailable:false},{...response,disposableCheckout:false},
  {...response,kind:'BLOCKED'},{...response,payableMinor:11900},{...response,discountMinor:7999},
  {...response,quote:{...quote,unit:'UNKNOWN'}},{...response,quote:{...quote,awardUnits:'3000'}},
  {...response,quote:{...quote,friendDiscountBps:10000}},{...response,quote:{...quote,extra:1}},
  {...response,quote:null},
 ])('rejects diagnostic, unsupported or inconsistent quote %#',raw=>expect(parseDisposableDynamicCheckoutResponse(raw)).toBeNull());
});

describe('normal runtime dynamic preview is not a checkout grant',()=>{
 const preview={ok:true,kind:'MATCH',previewOnly:true,financiallyEnabled:false,checkoutAvailable:false,friendDiscountBps:4000,subtotalMinor:20000,discountMinor:8000,payableMinor:12000};
 it('allows the exact read-only pricing display',()=>expect(parseDynamicReferralReadPreview(preview)).toEqual({friendDiscountBps:4000,subtotalMinor:20000,discountMinor:8000,payableMinor:12000}));
 it.each([{...preview,checkoutAvailable:true},{...preview,financiallyEnabled:true},{...preview,disposableCheckout:true},{...preview,quote:null},{...preview,payableMinor:12001}])('rejects a checkout or inconsistent preview %#',raw=>expect(parseDynamicReferralReadPreview(raw)).toBeNull());
});
