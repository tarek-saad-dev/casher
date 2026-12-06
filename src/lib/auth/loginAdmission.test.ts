import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createLoginAdmission, LOGIN_ADMISSION_POLICY } from './loginAdmission';
const policy={windowMs:1000,pairLimit:2,ipLimit:4,maxBuckets:10,maxConcurrent:3};
function admit(gate:ReturnType<typeof createLoginAdmission>,ip:string,name:string,now=0){
  const decision=gate.acquire(ip,name,now);
  if(!decision.allowed)throw Error('expected admission');
  return decision;
}
describe('bounded login admission',()=>{
  it('limits attempts for the same IP and normalized login without locking other accounts',()=>{
    const gate=createLoginAdmission(policy);
    admit(gate,'ip-a','Owner').release();
    admit(gate,'ip-a',' owner ').release();
    expect(gate.acquire('ip-a','OWNER',0)).toMatchObject({allowed:false,reason:'rate',retryAfter:1});
    admit(gate,'ip-a','other').release();
    admit(gate,'ip-b','owner').release();
  });
  it('limits IP-wide attempts across different names',()=>{
    const gate=createLoginAdmission(policy);
    for(let i=0;i<4;i++)admit(gate,'ip-a','user'+i).release();
    expect(gate.acquire('ip-a','new',0)).toMatchObject({allowed:false,reason:'rate'});
    admit(gate,'ip-b','new').release();
  });
  it('expires counters without a timer or permanent account lockout',()=>{
    const gate=createLoginAdmission(policy);
    admit(gate,'ip-a','owner').release();
    admit(gate,'ip-a','owner').release();
    expect(gate.acquire('ip-a','owner',999)).toMatchObject({allowed:false,retryAfter:1});
    admit(gate,'ip-a','owner',1000).release();
    expect(gate.size()).toBe(2);
  });
  it('bounds distinct identities and never evicts live buckets to admit new ones',()=>{
    const gate=createLoginAdmission({...policy,maxBuckets:4});
    admit(gate,'a','a').release();admit(gate,'b','b').release();
    expect(gate.size()).toBe(4);
    expect(gate.acquire('c','c',0)).toMatchObject({allowed:false,reason:'rate'});
    expect(gate.size()).toBe(4);
    admit(gate,'a','a').release();
    expect(gate.acquire('a','a',0)).toMatchObject({allowed:false,reason:'rate'});
    admit(gate,'c','c',1000).release();
    expect(gate.size()).toBe(2);
  });
  it('limits concurrent database/hash work and releases each lease only once',()=>{
    const gate=createLoginAdmission(policy);
    const a=admit(gate,'a','a'),b=admit(gate,'b','b'),c=admit(gate,'c','c');
    expect(gate.inFlight()).toBe(3);
    expect(gate.acquire('d','d',0)).toMatchObject({allowed:false,reason:'busy'});
    a.release();a.release();
    expect(gate.inFlight()).toBe(2);
    const d=admit(gate,'d','d');b.release();c.release();d.release();
    expect(gate.inFlight()).toBe(0);
  });
  it('uses bounded defaults without a background dependency',()=>{
    expect(LOGIN_ADMISSION_POLICY).toEqual({windowMs:60000,pairLimit:8,ipLimit:60,maxBuckets:4096,maxConcurrent:12});
  });
  it('wires admission before DB/hash work and releases on every route exit',()=>{
    const src=readFileSync('src/app/api/auth/login/route.ts','utf8');
    expect(src.indexOf('loginAdmission.acquire(')).toBeGreaterThan(src.indexOf('await readLoginInput(req)'));
    expect(src.indexOf('loginAdmission.acquire(')).toBeLessThan(src.indexOf('const db = await getPool()'));
    expect(src).toContain("status: 429");
    expect(src).toContain("'Retry-After': String(admission.retryAfter)");
    expect(src).toMatch(/finally\s*\{\s*releaseAdmission\?\.\(\);/);
  });
});
