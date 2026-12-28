import { describe,expect,it } from 'vitest';
import { mintMemberRescheduleOffer,verifyMemberRescheduleOffer } from '../memberRescheduleOffer';
const owner={tenantId:'11111111-1111-1111-1111-111111111111',accountId:'22222222-2222-2222-2222-222222222222',clientId:10};
const other={...owner,clientId:11};
const target={bookingCode:'BK-AAAABB',sourceRevision:'a'.repeat(64),branchCode:'GLEEM',barberId:5,workDate:'2027-01-01',time:'10:00',dayOffset:0 as const,startMs:1800000000000,endMs:1800001800000,serviceTermsFingerprint:'b'.repeat(64)};
const env={SESSION_SECRET:'fixture-only-explicit-signing-secret-00000'};
const now=1700000000000;
describe('short-lived signed member move offer',()=>{
  it('binds exact terms and owner without serializing internal member identifiers',()=>{
    const {token,expiresAtMs}=mintMemberRescheduleOffer(owner,target,env,now);
    const decoded=Buffer.from(token.split('.')[0],'base64url').toString();
    expect(decoded).not.toContain(owner.accountId);
    expect(decoded).not.toContain(owner.tenantId);
    expect(verifyMemberRescheduleOffer(owner,token,env,now+1)).toMatchObject({approvedOffer:{...owner,...target,expiresAtMs}});
  });
  it('rejects wrong owner, expired offer, modified payload or unconfigured secret',()=>{
    const {token,expiresAtMs}=mintMemberRescheduleOffer(owner,target,env,now);
    expect(()=>verifyMemberRescheduleOffer(other,token,env,now+1)).toThrow('OFFER_INVALID');
    expect(()=>verifyMemberRescheduleOffer(owner,token,env,expiresAtMs)).toThrow('OFFER_INVALID');
    const [payload,sig]=token.split('.');
    expect(()=>verifyMemberRescheduleOffer(owner,Buffer.from(JSON.stringify({...JSON.parse(Buffer.from(payload,'base64url').toString()),barberId:6})).toString('base64url')+'.'+sig,env,now)).toThrow('OFFER_INVALID');
    expect(()=>mintMemberRescheduleOffer(owner,target,{},now)).toThrow('OFFER_CONFIG_REQUIRED');
  });
});
