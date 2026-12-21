import { describe,expect,it } from 'vitest';
import { normalizeOwnerRecoveryPhone,validateOwnerContactSend,validateOwnerContactVerification,OWNER_CONTACT_PURPOSE } from './staffOwnerContact';
const phone='201012345678', id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',now=1000000;
const sent={purpose:OWNER_CONTACT_PURPOSE,status:'SENT',phoneNormalized:phone,challengeId:id,expiresAtMs:now+300000};
const verified={purpose:OWNER_CONTACT_PURPOSE,verified:true,phoneNormalized:phone,challengeId:id};
describe('owner first-contact enrollment contract',()=>{
  it('normalizes only valid Egyptian mobile numbers',()=>{
    expect(normalizeOwnerRecoveryPhone('01012345678')).toBe(phone);
    expect(normalizeOwnerRecoveryPhone('+20 101 234 5678')).toBe(phone);
    for(const value of ['01912345678','x01012345678','0101234567',null,123])expect(()=>normalizeOwnerRecoveryPhone(value)).toThrow();
  });
  it('requires dedicated purpose, definite send and bounded expiry',()=>{
    expect(validateOwnerContactSend(phone,sent,now)).toBe(true);
    for(const change of [{purpose:'SIGNUP'},{status:'UNKNOWN'},{expiresAtMs:now},{expiresAtMs:now+300001},{phoneNormalized:'201112345678'},{challengeId:'invalid'}])
      expect(validateOwnerContactSend(phone,{...sent,...change},now)).toBe(false);
  });
  it('requires exact successful provider confirmation; signup and other challenges are not accepted',()=>{
    expect(validateOwnerContactVerification(phone,id,verified)).toBe(true);
    for(const change of [{purpose:'SIGNUP'},{purpose:'OWNER_RECOVERY'},{verified:false},{phoneNormalized:'201112345678'},{challengeId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}])
      expect(validateOwnerContactVerification(phone,id,{...verified,...change})).toBe(false);
  });
});
