import { describe, expect, it } from 'vitest';
import { readLoginInput, MAX_LOGIN_BODY_BYTES } from '@/lib/auth/loginInput';
import { decodeSessionToken, encodeSessionPayload, SESSION_MAX_AGE } from '@/lib/session';
import type { SessionPayload } from '@/lib/session-types';

const req=(body:string,headers:Record<string,string>={})=>new Request('http://localhost/api/auth/login',{method:'POST',headers:{'content-type':'application/json',...headers},body});
describe('bounded login input',()=>{
  it('preserves existing login whitespace semantics',async()=>{
    expect(await readLoginInput(req(JSON.stringify({loginName:' user ',password:' pass '})))).toEqual({ok:true,input:{loginName:'user',password:'pass'}});
  });
  it.each(['null','[]','42','{"loginName":5,"password":"x"}','{"loginName":"x","password":{}}','{'])('rejects malformed input %s',async body=>{
    expect(await readLoginInput(req(body))).toMatchObject({ok:false,status:400});
  });
  it('rejects non-JSON and cross-site login',async()=>{
    expect(await readLoginInput(req('{}',{'content-type':'text/plain'}))).toMatchObject({ok:false,status:415});
    expect(await readLoginInput(req('{}',{'sec-fetch-site':'cross-site'}))).toMatchObject({ok:false,status:403});
  });
  it('limits real body bytes even without content length',async()=>{
    expect(await readLoginInput(req(JSON.stringify({loginName:'a',password:'ع'.repeat(MAX_LOGIN_BODY_BYTES)})))).toMatchObject({ok:false,status:413});
    expect(await readLoginInput(req('{}',{'content-length':String(MAX_LOGIN_BODY_BYTES+1)}))).toMatchObject({ok:false,status:413});
  });
  it('limits fields before password hashing',async()=>{
    expect(await readLoginInput(req(JSON.stringify({loginName:'a',password:'b'.repeat(1025)})))).toMatchObject({ok:false,status:400});
  });
});
const env={NODE_ENV:'production',SESSION_SECRET:'synthetic-test-only-key'} as NodeJS.ProcessEnv;
const now=1800000000;
const claims:SessionPayload={UserID:1,UserName:'QA',UserLevel:'admin',ActiveBranchID:1,ActiveBranchCode:'QA',BranchSessionVersion:1,TenantId:'qa-tenant',MembershipId:'qa-member',iat:now};
const decode=(changes:Partial<SessionPayload>={})=>decodeSessionToken(encodeSessionPayload({...claims,...changes},env),env,now);
describe('session verification hardening',()=>{
  it('preserves existing signed sessions and tolerates a small clock difference',()=>{
    expect(decode()).toMatchObject({ok:true,payload:claims});
    expect(decode({iat:now+120})).toMatchObject({ok:true});
  });
  it('rejects future and expired sessions',()=>{
    expect(decode({iat:now+121})).toMatchObject({ok:false,reason:'invalid'});
    expect(decode({iat:now-SESSION_MAX_AGE-1})).toMatchObject({ok:false,reason:'expired'});
  });
  it('rejects malformed or modified signatures and oversized cookies',()=>{
    const token=encodeSessionPayload(claims,env);
    expect(decodeSessionToken(token.slice(0,-1)+(token.endsWith('A')?'B':'A'),env,now)).toMatchObject({ok:false,reason:'tampered'});
    expect(decodeSessionToken(token+'!',env,now)).toMatchObject({ok:false,reason:'tampered'});
    expect(decodeSessionToken('x'.repeat(8193),env,now)).toMatchObject({ok:false,reason:'invalid'});
  });
  it('rejects signed malformed claims',()=>{
    expect(decode({iat:now+.5})).toMatchObject({ok:false,reason:'invalid'});
    expect(decode({UserID:1.5})).toMatchObject({ok:false,reason:'invalid'});
    expect(decodeSessionToken(encodeSessionPayload(null as unknown as SessionPayload,env),env,now)).toMatchObject({ok:false,reason:'invalid'});
  });
});
