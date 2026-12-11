import {NextRequest} from 'next/server';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
const stub=vi.hoisted(()=>({session:vi.fn(),key:vi.fn(),query:vi.fn(),activate:vi.fn(),inputs:[] as unknown[][]}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/cut-club/memberOtp',()=>({
  getCutClubSession:stub.session,secureBffKey:stub.key,
  ClubAuthError:class extends Error{constructor(public code:string,public status:number){super(code);}}
}));
vi.mock('@/lib/db',()=>({sql:{UniqueIdentifier:'uuid',Int:'int'},getPool:async()=>({request:()=>{
  const req={input(...args:unknown[]){stub.inputs.push(args);return req;},query:stub.query};return req;
}})}));
vi.mock('@/lib/referrals/memberReferralActivation',()=>({activateHistoricalMemberReferral:stub.activate}));
import {ClubAuthError} from '@/lib/cut-club/memberOtp';
import {GET,POST} from '@/app/api/public/cut-club/referrals/route';
const code='CUT-0123456789ABCDEF01234567';
const summary={successfulReferrals:2,availableRewards:1,usedRewards:1};
const row={Code:code,HasPaid:1,SuccessfulReferrals:2,AvailableRewards:1,UsedRewards:1};
const req=()=>new NextRequest('http://localhost/api/public/cut-club/referrals?clientId=999&tenantId=other',{headers:{authorization:'Bearer trusted','x-cut-club-session':'verified'}});
describe('verified member referral endpoint',()=>{
  beforeEach(()=>{
    vi.resetAllMocks();stub.inputs.length=0;
    vi.stubEnv('CUT_CLUB_PERMANENT_REFERRALS_ENABLED','true');
    vi.stubEnv('CUT_CLUB_HISTORICAL_REFERRAL_ACTIVATION_ENABLED','true');
    stub.key.mockReturnValue(true);stub.session.mockResolvedValue({tenantId:'session-tenant',legacyClientId:7,linkStatus:'ACTIVE'});
    stub.query.mockResolvedValue({recordset:[row]});
  });
  afterEach(()=>vi.unstubAllEnvs());
  it('rejects unauthorized BFF before reading a session',async()=>{
    stub.key.mockReturnValue(false);
    expect((await GET(req())).status).toBe(401);expect(stub.session).not.toHaveBeenCalled();
  });
  it('fails closed before release',async()=>{
    vi.stubEnv('CUT_CLUB_PERMANENT_REFERRALS_ENABLED','false');
    expect((await GET(req())).status).toBe(503);expect(stub.session).not.toHaveBeenCalled();
  });
  it('requires a valid customer session',async()=>{
    stub.session.mockResolvedValue(null);
    expect((await GET(req())).status).toBe(401);expect(stub.query).not.toHaveBeenCalled();
  });
  it.each(['UNLINKED','REVIEW_REQUIRED'])('never reads a code for %s',async(linkStatus)=>{
    stub.session.mockResolvedValue({tenantId:'session-tenant',legacyClientId:7,linkStatus});
    expect(await (await GET(req())).json()).toEqual({ok:true,referral:{status:'LINK_REQUIRED',code:null}});
    expect(stub.query).not.toHaveBeenCalled();
  });
  it('reads only the owner and tenant in the verified session without mutations',async()=>{
    const res=await GET(req());
    expect(await res.json()).toEqual({ok:true,referral:{status:'ACTIVE',code,canActivate:false,summary}});
    expect(stub.session).toHaveBeenCalledWith('verified');
    expect(stub.inputs).toEqual([['tenant','uuid','session-tenant'],['client','int',7]]);
    expect(stub.query.mock.calls[0][0]).toMatch(/WHERE c\.TenantId=@tenant AND c\.ClientID=@client/);
    expect(stub.query.mock.calls[0][0]).toMatch(/^\s*SELECT\b/);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
  it('never makes up a code when none is activated',async()=>{
    stub.query.mockResolvedValue({recordset:[{...row,Code:null,HasPaid:1}]});
    expect(await (await GET(req())).json()).toEqual({ok:true,referral:{status:'NOT_ACTIVATED',code:null,canActivate:true,summary}});
    stub.query.mockResolvedValue({recordset:[{...row,HasPaid:0}]});
    expect(await (await GET(req())).json()).toEqual({ok:true,referral:{status:'NOT_ACTIVATED',code:null,canActivate:false,summary}});
  });
  it.each([{rows:[{...row,Code:'fake'}]},{rows:[row,row]}])('fails closed for inconsistent data',async({rows})=>{
    stub.query.mockResolvedValue({recordset:rows});
    expect((await GET(req())).status).toBe(503);
  });
  it('does not advertise historical activation when the separate switch is off',async()=>{
    vi.stubEnv('CUT_CLUB_HISTORICAL_REFERRAL_ACTIVATION_ENABLED','false');
    stub.query.mockResolvedValue({recordset:[{...row,Code:null,HasPaid:1}]});
    expect(await (await GET(req())).json()).toMatchObject({referral:{status:'NOT_ACTIVATED',canActivate:false}});
    expect(stub.activate).not.toHaveBeenCalled();
  });
  function postReq(){return new NextRequest('http://localhost/api/public/cut-club/referrals?clientId=999&tenantId=other',{method:'POST',headers:{authorization:'Bearer trusted','x-cut-club-session':'verified','content-type':'application/json'},body:JSON.stringify({clientId:999,tenantId:'other'})});}
  it('POST requires both trusted BFF and released program before activation',async()=>{
    stub.key.mockReturnValue(false);
    expect((await POST(postReq())).status).toBe(401);
    stub.key.mockReturnValue(true);
    vi.stubEnv('CUT_CLUB_PERMANENT_REFERRALS_ENABLED','false');
    expect((await POST(postReq())).status).toBe(503);
    expect(stub.activate).not.toHaveBeenCalled();
  });
  it('POST uses only the session token, then reads the session-owned code',async()=>{
    const res=await POST(postReq());
    expect(stub.activate).toHaveBeenCalledOnce();expect(stub.activate).toHaveBeenCalledWith('verified');
    expect(stub.session).toHaveBeenCalledWith('verified');
    expect(stub.inputs).toEqual([['tenant','uuid','session-tenant'],['client','int',7]]);
    expect(await res.json()).toEqual({ok:true,referral:{status:'ACTIVE',code,canActivate:false,summary}});
    expect(res.headers.get('cache-control')).toContain('no-store');
  });
  it('POST returns a typed activation denial and does not read referral data',async()=>{
    stub.activate.mockRejectedValue(new ClubAuthError('PAID_VISIT_REQUIRED',409));
    const res=await POST(postReq());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ok:false,code:'PAID_VISIT_REQUIRED'});
    expect(stub.query).not.toHaveBeenCalled();
  });
  it('returns a generic unavailable status on SQL failure',async()=>{
    stub.query.mockRejectedValue(new Error('internal SQL detail'));
    expect(await (await GET(req())).json()).toEqual({ok:false,code:'REFERRALS_UNAVAILABLE'});
  });
});
