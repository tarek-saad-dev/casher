import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionPayload } from '../session-types';

const state = vi.hoisted(() => ({
  get: vi.fn(), set: vi.fn(), delete: vi.fn(), getPool: vi.fn(), readEpoch: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({get:state.get,set:state.set,delete:state.delete}) }));
vi.mock('../db', () => ({ getPool: state.getPool }));
vi.mock('./staffEpochRepository', () => ({ readStaffEpoch: state.readEpoch }));

import { createSession, decodeSessionToken, encodeSessionPayload, getSession, SESSION_MAX_AGE, verifySessionCookie } from '../session';

const now = 1800000000;
const original: SessionPayload = {UserID:41,UserName:'QA',UserLevel:'admin',ActiveBranchID:1,ActiveBranchCode:'A',BranchSessionVersion:1,TenantId:'qa-tenant',MembershipId:'qa-member',iat:now-600,CredentialEpoch:3};
const setToken=(payload:SessionPayload)=>state.get.mockReturnValue({value:encodeSessionPayload(payload)});
const current=(epoch:number,userId=41)=>({kind:'current',userId,epoch});

describe('signed credential epoch session boundary (pre-rollout)',()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now*1000));
    vi.stubEnv('SESSION_SECRET','fixture-only-staff-epoch-secret');
    vi.stubEnv('STAFF_EPOCH_STAGING_ONLY','');
    state.getPool.mockResolvedValue({});
    state.readEpoch.mockResolvedValue(current(3));
    setToken(original);
  });
  afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();});
  it('keeps existing unbound cookie behavior and does not query the epoch table',async()=>{
    const {CredentialEpoch:_,...legacy}=original;
    setToken(legacy);
    expect(await verifySessionCookie()).toEqual({ok:true,payload:legacy});
    expect(state.getPool).not.toHaveBeenCalled();
    expect(state.set).not.toHaveBeenCalled();
  });
  it('strict staging rejects unbound verification and issuance without touching SQL',async()=>{
    vi.stubEnv('STAFF_EPOCH_STAGING_ONLY','1');
    const {CredentialEpoch:_,...legacy}=original;
    setToken(legacy);
    expect(await verifySessionCookie()).toEqual({ok:false,reason:'legacy'});
    await expect(createSession(original)).rejects.toThrow('SESSION_CREDENTIAL_PROOF_REQUIRED');
    expect(state.getPool).not.toHaveBeenCalled();
    expect(state.set).not.toHaveBeenCalled();
  });
  it('strict staging refuses a bound cookie against wrong database identity',async()=>{
    vi.stubEnv('STAFF_EPOCH_STAGING_ONLY','1');
    state.getPool.mockResolvedValue({request:()=>({query:async()=>({recordset:[{db:'last132',login:'drvo_agent'}]})})});
    await expect(verifySessionCookie()).rejects.toThrow('SESSION_EPOCH_UNAVAILABLE');
    expect(state.readEpoch).not.toHaveBeenCalled();
  });
  it('preserves valid signed epoch including zero and rejects malformed explicit epochs',()=>{
    expect(decodeSessionToken(encodeSessionPayload({...original,CredentialEpoch:0}))).toMatchObject({ok:true,payload:{CredentialEpoch:0}});
    for(const value of [null,'3',-1,1.5,2147483648]){
      const token=encodeSessionPayload({...original,CredentialEpoch:value} as SessionPayload);
      expect(decodeSessionToken(token)).toEqual({ok:false,reason:'invalid'});
    }
  });
  it('requires the authoritative account epoch for an explicitly bound cookie',async()=>{
    expect(await getSession()).toMatchObject({UserID:41,TenantId:'qa-tenant'});
    expect(state.readEpoch).toHaveBeenCalledWith({},41);
    state.readEpoch.mockResolvedValue(current(4));
    expect(await verifySessionCookie()).toEqual({ok:false,reason:'revoked'});
    expect(await getSession()).toBeNull();
    expect(state.delete).not.toHaveBeenCalled();
  });
  it('does not permit another account or an inactive account',async()=>{
    state.readEpoch.mockResolvedValue(current(3,42));
    expect(await getSession()).toBeNull();
    state.readEpoch.mockResolvedValue({kind:'account_inactive'});
    expect(await getSession()).toBeNull();
  });
  it('fails closed without mutating the cookie on unavailable SQL',async()=>{
    state.readEpoch.mockResolvedValue({kind:'unavailable'});
    await expect(verifySessionCookie()).rejects.toThrow('SESSION_EPOCH_UNAVAILABLE');
    state.getPool.mockRejectedValue(new Error('fixture failure'));
    await expect(getSession()).rejects.toThrow('SESSION_EPOCH_UNAVAILABLE');
    expect(state.set).not.toHaveBeenCalled();
    expect(state.delete).not.toHaveBeenCalled();
  });
  it('reissues the exact bound epoch and retains original expiry on branch switch',async()=>{
    await createSession({...original,ActiveBranchID:2,ActiveBranchCode:'B'},{epoch:3,issuedAt:original.iat});
    const [,token,options]=state.set.mock.calls[0];
    expect(decodeSessionToken(token)).toMatchObject({ok:true,payload:{CredentialEpoch:3,iat:original.iat,ActiveBranchID:2}});
    expect(options.maxAge).toBe(SESSION_MAX_AGE-600);
  });
  it('rejects a concurrent reset before reissue without writing any cookie',async()=>{
    expect((await verifySessionCookie()).ok).toBe(true);
    state.readEpoch.mockResolvedValue(current(4));
    await expect(createSession(original,{epoch:3,issuedAt:original.iat})).rejects.toThrow('SESSION_CREDENTIAL_REVOKED');
    expect(state.set).not.toHaveBeenCalled();
  });
  it('rejects expired proof and retains existing unbound issuance path',async()=>{
    await expect(createSession(original,{epoch:3,issuedAt:now-SESSION_MAX_AGE})).rejects.toThrow('SESSION_CREDENTIAL_PROOF_INVALID');
    expect(state.set).not.toHaveBeenCalled();
    await createSession(original);
    expect(state.getPool).not.toHaveBeenCalled();
    const [,token,options]=state.set.mock.calls[0];
    expect(decodeSessionToken(token)).toMatchObject({ok:true,payload:{iat:now}});
    const decoded=decodeSessionToken(token);
    if(decoded.ok)expect(decoded.payload.CredentialEpoch).toBeUndefined();
    expect(options.maxAge).toBe(SESSION_MAX_AGE);
  });
});
