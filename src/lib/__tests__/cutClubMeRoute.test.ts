import {beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
vi.mock('server-only',()=>({}));
const fake=vi.hoisted(()=>({session:vi.fn(),device:vi.fn(),query:vi.fn()}));
vi.mock('@/lib/cut-club/memberOtp',()=>({
  secureBffKey:(auth:string|null)=>auth==='Bearer trusted-test-key',
  getCutClubSession:fake.session,
  readCutClubSessionDevice:fake.device,
  CLUB_SPEND_OTP_MAX_AGE_SECONDS:30*86400,
  cutClubOtpDisabled:()=>process.env.CUT_CLUB_OTP_DISABLED==='true',
  ClubAuthError:class ClubAuthError extends Error{constructor(public code:string,public status:number){super(code);}},
}));
vi.mock('@/lib/db',()=>({
  getPool:async()=>({request:()=>{const r={input:()=>r,query:fake.query};return r;}}),
  sql:{UniqueIdentifier:'uuid',Int:'int'},
}));
import {GET} from '@/app/api/public/cut-club/me/route';
const ask=(auth='Bearer trusted-test-key')=>GET(new NextRequest('https://ops.cutsaloon.com/api/public/cut-club/me',{
  headers:{Authorization:auth,'x-cut-club-session':'S'.repeat(43)}}));
describe('CUT CLUB /me for the booking contact step',()=>{
  beforeEach(()=>{for(const f of Object.values(fake))f.mockReset();});
  it('refuses a caller without the website key',async()=>{
    expect((await ask('Bearer nope')).status).toBe(401);
    expect(fake.session).not.toHaveBeenCalled();
  });
  it('answers 401 with no session',async()=>{
    fake.session.mockResolvedValue(null);
    expect((await ask()).status).toBe(401);
  });
  it('gives a linked member their phone and name, and whether they may spend',async()=>{
    fake.session.mockResolvedValue({accountId:'a',tenantId:'t',legacyClientId:7,linkStatus:'ACTIVE'});
    fake.device.mockResolvedValue({accountId:'a',phoneNormalized:'201001234567',otpAgeSeconds:40*86400});
    fake.query.mockResolvedValue({recordset:[{Name:'Ahmed Ali'}]});
    const r=await ask();
    expect(await r.json()).toEqual({ok:true,phone:'01001234567',name:'Ahmed Ali',linkStatus:'ACTIVE',maySpend:false});
  });
  it('gives an unlinked verified phone no name',async()=>{
    fake.session.mockResolvedValue({accountId:'a',tenantId:'t',legacyClientId:null,linkStatus:'UNLINKED'});
    fake.device.mockResolvedValue({accountId:'a',phoneNormalized:'201551234567',otpAgeSeconds:60});
    const r=await ask();
    expect(await r.json()).toEqual({ok:true,phone:'01551234567',name:null,linkStatus:'UNLINKED',maySpend:true});
    expect(fake.query).not.toHaveBeenCalled();
  });
});
