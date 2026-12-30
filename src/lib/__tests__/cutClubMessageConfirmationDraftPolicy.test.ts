import { describe, expect, it } from 'vitest';
import { canOfferMessageConfirmation, hasFreshVerifiedOtp, mayClaimMessage, canConsumeMessage, validateProviderStart,
  type AuthProof, type MessagePending, type ProviderReceipt, type PairedProviderScope, type ProviderStarted, type ExpectedMessageStart } from '../cut-club/messageConfirmationDraftPolicy';

const now=1_800_000_000_000, tenantId='11111111-1111-4111-8111-111111111111', requestId='22222222-2222-4222-8222-222222222222', challengeId='33333333-3333-4333-8333-333333333333';
const scope:PairedProviderScope={businessId:'44444444-4444-4444-8444-444444444444',integrationId:'55555555-5555-4555-8555-555555555555',channelId:'66666666-6666-4666-8666-666666666666',accountKey:'account-test',destinationPhone:'201000000001'};
const pending:MessagePending={tenantId,requestId,challengeId,phone:'201000000002',purpose:'LOGIN',
  browserTokenDigest:'a'.repeat(64),scope,createdAtMs:now-1000,expiresAtMs:now+1000,status:'READY',lease:null};
const lease='77777777-7777-4777-8777-777777777777', claiming={...pending,status:'VERIFYING' as const,lease};
const receipt:ProviderReceipt={tenantId,requestId,challengeId,phone:pending.phone,purpose:'LOGIN',scope,
  status:'CONSUMED',verified:true,inboundAtMs:now-500,consumedAtMs:now};
const otp:AuthProof={method:'OTP',verifiedAtMs:now-100,otpVerifiedAtMs:now-100};
describe('OFF-only dual CUT CLUB authentication contract draft',()=>{
  it('never allows activation from environment values or OTP pause',()=>{
    expect(canOfferMessageConfirmation(true,false)).toBe(false);
    expect(canOfferMessageConfirmation(false,false)).toBe(false);
    expect(canOfferMessageConfirmation(true,true)).toBe(false);
  });
  it('requires explicit recent OTP provenance; no legacy or message session is spend-eligible',()=>{
    expect(hasFreshVerifiedOtp(otp,now,60_000)).toBe(true);
    expect(hasFreshVerifiedOtp({method:null,verifiedAtMs:null,otpVerifiedAtMs:null},now,60_000)).toBe(false);
    expect(hasFreshVerifiedOtp({method:'WHATSAPP_MESSAGE',verifiedAtMs:now,otpVerifiedAtMs:null},now,60_000)).toBe(false);
    expect(hasFreshVerifiedOtp({method:'OTP',verifiedAtMs:now,otpVerifiedAtMs:null},now,60_000)).toBe(false);
    expect(hasFreshVerifiedOtp({...otp,otpVerifiedAtMs:now-1},now,60_000)).toBe(false);
    expect(hasFreshVerifiedOtp({...otp,verifiedAtMs:now+1,otpVerifiedAtMs:now+1},now,60_000)).toBe(false);
    expect(hasFreshVerifiedOtp({method:'OTP',verifiedAtMs:now-60_001,otpVerifiedAtMs:now-60_001},now,60_000)).toBe(false);
    expect(hasFreshVerifiedOtp(otp,now,NaN)).toBe(false);
  });
  it('binds provider start evidence to expected tenant/request/sender/purpose and pinned scope before a local pending row',()=>{
    const expected:ExpectedMessageStart={tenantId,requestId,phone:pending.phone,purpose:'LOGIN',browserTokenDigest:pending.browserTokenDigest,scope};
    const started:ProviderStarted={tenantId,requestId,challengeId,phone:pending.phone,purpose:'LOGIN',scope,
      createdAtMs:now-1000,expiresAtMs:now+119000,message:'CUT CLUB: أؤكد تسجيل الدخول. طلب: '+ 'A'.repeat(32)};
    expect(validateProviderStart(started,expected,now)?.challengeId).toBe(challengeId);
    for(const change of [{tenantId:'foreign'},{requestId:'other'},{phone:'201000000003'},{purpose:'CUT_CLUB_SIGNUP' as const},
      {scope:{...scope,channelId:'other'}},{challengeId:'invalid'}, {message:'generic login'}, {expiresAtMs:now+120000},
      {createdAtMs:now+1}]) expect(validateProviderStart({...started,...change},expected,now)).toBe(null);
    expect(validateProviderStart(null,expected,now)).toBe(null);
  });
  it('claims only a fresh, scoped, exact browser pending token in READY state',()=>{
    expect(mayClaimMessage(pending,tenantId,pending.browserTokenDigest,now)).toBe(true);
    expect(mayClaimMessage(pending,'foreign',pending.browserTokenDigest,now)).toBe(false);
    expect(mayClaimMessage(pending,tenantId,'b'.repeat(64),now)).toBe(false);
    expect(mayClaimMessage({...pending,status:'CANCELLED'},tenantId,pending.browserTokenDigest,now)).toBe(false);
    expect(mayClaimMessage(claiming,tenantId,pending.browserTokenDigest,now)).toBe(false);
    expect(mayClaimMessage(pending,tenantId,pending.browserTokenDigest,pending.expiresAtMs)).toBe(false);
  });
  it('only consumes signed paired-provider evidence of the exact pending claim and active lease',()=>{
    expect(canConsumeMessage(claiming,receipt,scope,tenantId,pending.browserTokenDigest,lease,now)).toBe(true);
    expect(canConsumeMessage(claiming,{...receipt,scope:null} as unknown as ProviderReceipt,scope,tenantId,pending.browserTokenDigest,lease,now)).toBe(false);
    expect(canConsumeMessage(claiming,null as unknown as ProviderReceipt,scope,tenantId,pending.browserTokenDigest,lease,now)).toBe(false);
    const mismatches:Partial<ProviderReceipt>[]=[
      {tenantId:'foreign'},{requestId:'other-request'},{challengeId:'other-challenge'},{phone:'201000000003'},
      {purpose:'CUT_CLUB_SIGNUP'},{status:'PENDING'},{verified:false},{inboundAtMs:pending.createdAtMs-1},
      {inboundAtMs:now+1},{consumedAtMs:now+1},{consumedAtMs:now-999},
      ...(['businessId','integrationId','channelId','accountKey','destinationPhone'] as const).map(k=>({scope:{...scope,[k]:'wrong'}}))
    ];
    for(const change of mismatches)expect(canConsumeMessage(claiming,{...receipt,...change},scope,tenantId,pending.browserTokenDigest,lease,now)).toBe(false);
    expect(canConsumeMessage({...claiming,status:'CONSUMED'},receipt,scope,tenantId,pending.browserTokenDigest,lease,now)).toBe(false);
    expect(canConsumeMessage({...claiming,status:'CANCELLED'},receipt,scope,tenantId,pending.browserTokenDigest,lease,now)).toBe(false);
    expect(canConsumeMessage(claiming,receipt,{...scope,accountKey:'other'},tenantId,pending.browserTokenDigest,lease,now)).toBe(false);
    expect(canConsumeMessage(claiming,receipt,scope,tenantId,pending.browserTokenDigest,'wrong',now)).toBe(false);
    expect(canConsumeMessage(claiming,receipt,scope,tenantId,pending.browserTokenDigest,lease,pending.expiresAtMs)).toBe(false);
  });
});
