import {describe,it,expect} from 'vitest';
import {ownerResetQaEnabled,validResetSend,validResetVerification,validNewOwnerPassword,OWNER_RESET_PURPOSE} from './staffOwnerPasswordReset';
const phone='201012345678',id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',now=1000000;
describe('owner recovery purpose and isolation',()=>{
  it('requires all disposable flags and never enables production',()=>{
    const env={NODE_ENV:'test',GITHUB_ACTIONS:'true',CI:'true',STAFF_EPOCH_DISPOSABLE_SQL:'1',STAFF_EPOCH_STAGING_ONLY:'1',OWNER_PASSWORD_RESET_QA:'1'};
    expect(ownerResetQaEnabled(env)).toBe(true);
    for(const k of Object.keys(env))expect(ownerResetQaEnabled({...env,[k]:''})).toBe(false);
    expect(ownerResetQaEnabled({...env,NODE_ENV:'production'})).toBe(false);
  });
  it('rejects signup/enrollment, ambiguous delivery and expired send proof',()=>{
    const ack={purpose:OWNER_RESET_PURPOSE,status:'SENT',phoneNormalized:phone,challengeId:id,expiresAtMs:now+300000};
    expect(validResetSend(phone,ack,now)).toBe(true);
    for(const change of [{purpose:'SIGNUP'},{purpose:'OWNER_CONTACT_ENROLLMENT'},{status:'UNKNOWN'},{expiresAtMs:now},{expiresAtMs:now+300001}])
      expect(validResetSend(phone,{...ack,...change},now)).toBe(false);
  });
  it('requires matching dedicated verification and password policy',()=>{
    const ack={purpose:OWNER_RESET_PURPOSE,verified:true,phoneNormalized:phone,challengeId:id};
    expect(validResetVerification(phone,id,ack)).toBe(true);
    expect(validResetVerification(phone,id,{...ack,purpose:'OWNER_CONTACT_ENROLLMENT'})).toBe(false);
    expect(validResetVerification(phone,id,{...ack,verified:false})).toBe(false);
    expect(validResetVerification(phone,id,{...ack,phoneNormalized:'201112345678'})).toBe(false);
    expect(validNewOwnerPassword('fixture-long-password')).toBe(true);
    for(const password of ['short',' fixture-long-password','fixture-long-password ', 'x'.repeat(129),null])expect(validNewOwnerPassword(password)).toBe(false);
  });
});
