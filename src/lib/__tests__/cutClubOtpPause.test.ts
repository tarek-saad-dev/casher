import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({send:vi.fn(),verify:vi.fn(),getPool:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({getPool:mocks.getPool,sql:{
  Char:vi.fn((x)=>'Char'+x),NVarChar:vi.fn((x)=>'NVarChar'+x),
  VarChar:vi.fn((x)=>'VarChar'+x),UniqueIdentifier:'uuid',DateTime2:'dt2',Int:'int',
}}));
vi.mock('@/lib/integrations/drvowaClient',()=>({sendDrvowaCutClubOtp:mocks.send,verifyDrvowaCutClubOtp:mocks.verify}));
import {
  cutClubOtpDisabled,startCutClubOtp,signInCutClubWithoutOtp,startCutClubReauth,cutClubSessionMaySpend,newOpaque,
} from '../cut-club/memberOtp';

const tenant='413d433e-f36b-1410-8820-009ec495c7e1';
describe('CUT CLUB WhatsApp code pause (CUT_CLUB_OTP_DISABLED)',()=>{
  beforeEach(()=>{
    mocks.send.mockReset();mocks.verify.mockReset();mocks.getPool.mockReset();
    process.env.CUT_CLUB_MEMBER_WALLET_ENABLED='true';
    process.env.CUT_CLUB_AUTH_TENANT_ID=tenant;
    process.env.CUT_CLUB_AUTH_TENANT_CODE='CUT_SALON_TEST';
  });
  afterEach(()=>{delete process.env.CUT_CLUB_OTP_DISABLED;});
  it('is on only for the exact value true',()=>{
    expect(cutClubOtpDisabled({} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(cutClubOtpDisabled({CUT_CLUB_OTP_DISABLED:'false'} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(cutClubOtpDisabled({CUT_CLUB_OTP_DISABLED:'1'} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(cutClubOtpDisabled({CUT_CLUB_OTP_DISABLED:'true'} as unknown as NodeJS.ProcessEnv)).toBe(true);
  });
  it('never sends a WhatsApp code while paused',async()=>{
    process.env.CUT_CLUB_OTP_DISABLED='true';
    const fakeRequest:any={input:vi.fn(function(this:any){return this;}),
      query:vi.fn(async()=>({recordset:[{Ready:1}],rowsAffected:[1]}))};
    mocks.getPool.mockResolvedValue({request:()=>fakeRequest});
    await expect(startCutClubOtp('01557994946','LOGIN')).rejects.toThrow('WHATSAPP_NOT_READY');
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('refuses a code-free sign-in when the code is required',async()=>{
    await expect(signInCutClubWithoutOtp('01557994946','LOGIN')).rejects.toThrow('OTP_REQUIRED');
    expect(mocks.getPool).not.toHaveBeenCalled();
  });
  it('rejects a bad phone before touching the database while paused',async()=>{
    process.env.CUT_CLUB_OTP_DISABLED='true';
    await expect(signInCutClubWithoutOtp('123','LOGIN')).rejects.toThrow('INVALID_REQUEST');
    expect(mocks.getPool).not.toHaveBeenCalled();
  });
  it('lets an old session spend and sends no fresh code while paused',async()=>{
    const old={recordset:[{AccountID:'a',PhoneNormalized:'201557994946',OtpAgeSeconds:90*24*3600}]};
    mocks.getPool.mockResolvedValue({request:()=>({input(){return this;},query:async()=>old})});
    const token=newOpaque();
    expect(await cutClubSessionMaySpend(token)).toBe(false);
    process.env.CUT_CLUB_OTP_DISABLED='true';
    expect(await cutClubSessionMaySpend(token)).toBe(true);
    await expect(startCutClubReauth(token)).rejects.toThrow('WHATSAPP_NOT_READY');
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
