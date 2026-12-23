// @vitest-environment happy-dom
import {cleanup,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import PosOwnReferralCode,{parseOwnReferralCode,whatsappLink} from '@/components/pos/PosOwnReferralCode';

const CODE='CUT-0123456789ABCDEF01234567';
function stub(body:unknown,status=200){
  const fetcher=vi.fn().mockResolvedValue({ok:status>=200&&status<300,status,json:()=>Promise.resolve(body)});
  vi.stubGlobal('fetch',fetcher);return fetcher;
}
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

describe('cashier shows the customer their own referral code',()=>{
  it('reads only the selected customer with a no-store GET and shows the code with copy and WhatsApp',async()=>{
    const fetcher=stub({ok:true,clientId:45,status:'ACTIVE',code:CODE,successfulReferrals:2,whatsappTo:'201001234567'});
    render(<PosOwnReferralCode clientId={45}/>);
    await waitFor(()=>expect(screen.getByTestId('pos-own-referral-code-value')).toHaveTextContent(CODE));
    const [url,options]=fetcher.mock.calls[0];
    expect(url).toBe('/api/pos/referrals/own-code?clientId=45');
    expect(options).toMatchObject({method:'GET',cache:'no-store',credentials:'same-origin'});
    const wa=screen.getByTestId('pos-own-referral-whatsapp');
    expect(wa.getAttribute('href')).toContain('https://wa.me/201001234567?text=');
    expect(decodeURIComponent(wa.getAttribute('href')!.split('text=')[1])).toContain(CODE);
    expect(screen.getByTestId('pos-own-referral-copy')).toBeEnabled();
  });
  it('says the code comes with the first paid invoice when there is none yet',async()=>{
    stub({ok:true,clientId:46,status:'NOT_YET',code:null,successfulReferrals:0,whatsappTo:null});
    render(<PosOwnReferralCode clientId={46}/>);
    await waitFor(()=>expect(screen.getByTestId('pos-own-referral-code-pending')).toBeInTheDocument());
    expect(screen.queryByTestId('pos-own-referral-whatsapp')).toBeNull();
  });
  it('shows nothing while the feature is switched off',async()=>{
    const fetcher=stub({ok:false,code:'REFERRALS_NOT_READY'},503);
    const {container}=render(<PosOwnReferralCode clientId={47}/>);
    await waitFor(()=>expect(fetcher).toHaveBeenCalled());
    await waitFor(()=>expect(container).toBeEmptyDOMElement());
  });
  it('rejects a response for another customer or a malformed code',()=>{
    expect(parseOwnReferralCode({ok:true,clientId:9,status:'ACTIVE',code:CODE,successfulReferrals:0,whatsappTo:null},45)).toBeNull();
    expect(parseOwnReferralCode({ok:true,clientId:45,status:'ACTIVE',code:'CUT-xyz',successfulReferrals:0,whatsappTo:null},45)).toBeNull();
    expect(parseOwnReferralCode({ok:true,clientId:45,status:'ACTIVE',code:CODE,successfulReferrals:0,whatsappTo:'+1 555'},45)?.whatsappTo).toBeNull();
  });
  it('builds a WhatsApp link without a number when the mobile is unknown',()=>{
    expect(whatsappLink(CODE,null).startsWith('https://wa.me/?text=')).toBe(true);
  });
});

const auth=vi.hoisted(()=>({result:{tenantId:'413d433e-f36b-1410-8820-009ec495c7e1'} as unknown}));
const lib=vi.hoisted(()=>({read:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requirePageAccess:async()=>auth.result,isAuthResult:(v:unknown)=>!!v&&typeof v==='object'&&'tenantId' in (v as object)}));
vi.mock('@/lib/referrals/posOwnReferralCode',async()=>{
  const real=await vi.importActual<typeof import('@/lib/referrals/posOwnReferralCode')>('@/lib/referrals/posOwnReferralCode');
  return {...real,readPosOwnReferralCode:lib.read};
});
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({getPool:vi.fn(),sql:{}}));

describe('own-code route',()=>{
  beforeEach(()=>{lib.read.mockReset();process.env.POS_REFERRAL_OWN_CODE_ENABLED='true';process.env.CUT_CLUB_PERMANENT_REFERRALS_ENABLED='true';});
  afterEach(()=>{delete process.env.POS_REFERRAL_OWN_CODE_ENABLED;delete process.env.CUT_CLUB_PERMANENT_REFERRALS_ENABLED;});
  const req=(q:string)=>({nextUrl:new URL('http://localhost/api/pos/referrals/own-code'+q)}) as never;
  it('is switched off unless both flags are on',async()=>{
    delete process.env.POS_REFERRAL_OWN_CODE_ENABLED;
    const {GET}=await import('@/app/api/pos/referrals/own-code/route');
    expect((await GET(req('?clientId=5'))).status).toBe(503);
    expect(lib.read).not.toHaveBeenCalled();
  });
  it('reads the code for the signed-in tenant only',async()=>{
    lib.read.mockResolvedValueOnce({status:'ACTIVE',code:CODE,successfulReferrals:1,whatsappTo:null});
    const {GET}=await import('@/app/api/pos/referrals/own-code/route');
    const r=await GET(req('?clientId=5'));
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(lib.read).toHaveBeenCalledWith({tenantId:'413d433e-f36b-1410-8820-009ec495c7e1',clientId:5});
    expect(await r.json()).toMatchObject({ok:true,clientId:5,code:CODE});
  });
  it('rejects a bad client id and an unknown client',async()=>{
    const {GET}=await import('@/app/api/pos/referrals/own-code/route');
    expect((await GET(req('?clientId=abc'))).status).toBe(400);
    lib.read.mockResolvedValueOnce(null);
    expect((await GET(req('?clientId=6'))).status).toBe(404);
  });
});

describe('WhatsApp number',()=>{
  it('accepts Egyptian mobiles only',async()=>{
    const {whatsappNumber}=await vi.importActual<typeof import('@/lib/referrals/posOwnReferralCode')>('@/lib/referrals/posOwnReferralCode');
    expect(whatsappNumber('01001234567')).toBe('201001234567');
    expect(whatsappNumber('+20 100 123 4567')).toBe('201001234567');
    expect(whatsappNumber('00201001234567')).toBe('201001234567');
    expect(whatsappNumber('0123')).toBeNull();
    expect(whatsappNumber(null)).toBeNull();
  });
});
