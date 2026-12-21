import {NextRequest} from 'next/server';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
const stub=vi.hoisted(()=>({session:vi.fn(),key:vi.fn(),pool:vi.fn(),read:vi.fn(),begin:vi.fn(),commit:vi.fn(),rollback:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/cut-club/memberOtp',()=>({
 getCutClubSession:stub.session,secureBffKey:stub.key,
 ClubAuthError:class extends Error{constructor(public code:string,public status:number){super(code);}}
}));
vi.mock('@/lib/db',()=>({getPool:stub.pool,sql:{ISOLATION_LEVEL:{SERIALIZABLE:4},Transaction:class{
 begin=stub.begin;commit=stub.commit;rollback=stub.rollback;
}}}));
vi.mock('@/lib/referrals/programUnifiedRewardsRead',()=>({readOwnedUnifiedRewards:stub.read}));
import {parseMemberDynamicRewardsResponse} from '@/lib/cut-club/memberRewardReadContract';
import {GET,POST,OPTIONS} from '@/app/api/public/cut-club/referrals/rewards/route';
const req=()=>new NextRequest('http://localhost/api/public/cut-club/referrals/rewards?clientId=999&tenantId=other',
 {headers:{authorization:'Bearer bff','x-cut-club-session':'verified'}});
const rewards={coins:85.25,promoCreditMinor:4500,creditEarnedMinor:7500,creditSpentMinor:3000,vouchers:[],financiallyEnabled:false};
describe('member dynamic rewards read-only endpoint',()=>{
 beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv('CUT_CLUB_DYNAMIC_REWARDS_READ_ENABLED','true');
  stub.key.mockReturnValue(true);stub.session.mockResolvedValue({tenantId:'owned-tenant',legacyClientId:7,linkStatus:'ACTIVE'});
  stub.pool.mockResolvedValue({});stub.begin.mockResolvedValue(undefined);stub.commit.mockResolvedValue(undefined);
  stub.rollback.mockResolvedValue(undefined);stub.read.mockResolvedValue(rewards);
 });
 afterEach(()=>vi.unstubAllEnvs());
 it('requires BFF authentication and explicit release before touching session or SQL',async()=>{
  stub.key.mockReturnValue(false);expect((await GET(req())).status).toBe(401);
  stub.key.mockReturnValue(true);vi.stubEnv('CUT_CLUB_DYNAMIC_REWARDS_READ_ENABLED','false');
  expect((await GET(req())).status).toBe(503);
  expect(stub.session).not.toHaveBeenCalled();expect(stub.pool).not.toHaveBeenCalled();
 });
 it('rejects absent session and never reads rewards for unlinked member',async()=>{
  stub.session.mockResolvedValueOnce(null);expect((await GET(req())).status).toBe(401);
  stub.session.mockResolvedValueOnce({tenantId:'owned-tenant',legacyClientId:7,linkStatus:'REVIEW_REQUIRED'});
  expect(await (await GET(req())).json()).toEqual({ok:true,status:'LINK_REQUIRED',rewards:null});
  expect(stub.read).not.toHaveBeenCalled();
  expect(stub.commit).toHaveBeenCalledTimes(2);
 });
 it('uses only session identity and commits a serializable read, never advertises redemption',async()=>{
  const res=await GET(req());
  expect(await res.json()).toEqual({ok:true,status:'ACTIVE',rewards});
  expect(stub.session).toHaveBeenCalledWith('verified',expect.anything());
  expect(stub.session.mock.calls[0][1]).toBe(stub.read.mock.calls[0][0]);
  expect(stub.read).toHaveBeenCalledWith(expect.anything(),{tenantId:'owned-tenant',clientId:7});
  expect(stub.begin).toHaveBeenCalledWith(4);expect(stub.commit).toHaveBeenCalledOnce();
  expect(res.headers.get('cache-control')).toContain('no-store');
  expect(res.headers.get('access-control-allow-origin')).toBeNull();
 });
 it('rolls back on session lookup failure without reading any reward rows',async()=>{
  stub.session.mockRejectedValueOnce(Error('internal session error'));
  const res=await GET(req());expect(res.status).toBe(503);
  expect(stub.read).not.toHaveBeenCalled();expect(stub.rollback).toHaveBeenCalledOnce();
  expect(stub.commit).not.toHaveBeenCalled();
 });
 it('rolls back on inconsistent data and masks internal SQL errors',async()=>{
  stub.read.mockRejectedValueOnce(Error('internal details'));
  const res=await GET(req());expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ok:false,code:'DYNAMIC_REWARDS_UNAVAILABLE'});
  expect(stub.rollback).toHaveBeenCalledOnce();expect(stub.commit).not.toHaveBeenCalled();
 });
 it('keeps mutation and cross-origin preflight denied',async()=>{
  expect((await POST()).status).toBe(403);expect((await OPTIONS()).status).toBe(403);
  expect(stub.read).not.toHaveBeenCalled();
 });
});

describe('portable dynamic rewards read contract',()=>{
 const valid={ok:true,status:'ACTIVE',rewards:{...rewards,vouchers:[{voucherId:7,discountBps:2500,source:'PROGRAM',redemptionEnabled:false}]}};
 it('retains separate units, strips unrecognized metadata and keeps all actions disabled',()=>{
  expect(parseMemberDynamicRewardsResponse({...valid,rewards:{...valid.rewards,clientId:7}})).toEqual(valid);
  expect(parseMemberDynamicRewardsResponse({ok:true,status:'LINK_REQUIRED',rewards:null})).toEqual({ok:true,status:'LINK_REQUIRED',rewards:null});
 });
 it.each([{...valid,rewards:{...valid.rewards,promoCreditMinor:4501}},
  {...valid,rewards:{...valid.rewards,coins:85.251}},
  {...valid,rewards:{...valid.rewards,financiallyEnabled:true}},
  {...valid,rewards:{...valid.rewards,vouchers:[{...valid.rewards.vouchers[0],source:'LEGACY'}]}},
  {...valid,rewards:{...valid.rewards,vouchers:[...valid.rewards.vouchers,...valid.rewards.vouchers]}},
  {...valid,rewards:{...valid.rewards,vouchers:[{...valid.rewards.vouchers[0],redemptionEnabled:true}]}},
  {...valid,status:'LINK_REQUIRED'}])('rejects inconsistent reward payload %#',x=>expect(()=>parseMemberDynamicRewardsResponse(x)).toThrow());
 it('route fails closed on a contradictory ledger response',async()=>{
  vi.stubEnv('CUT_CLUB_DYNAMIC_REWARDS_READ_ENABLED','true');
  try{
   stub.key.mockReturnValue(true);stub.session.mockResolvedValue({tenantId:'owned-tenant',legacyClientId:7,linkStatus:'ACTIVE'});
   stub.pool.mockResolvedValue({});stub.begin.mockResolvedValue(undefined);stub.commit.mockResolvedValue(undefined);
   stub.read.mockResolvedValue({...rewards,promoCreditMinor:4501});
   const r=await GET(req());expect(r.status).toBe(503);
   expect(await r.json()).toEqual({ok:false,code:'DYNAMIC_REWARDS_UNAVAILABLE'});
  }finally{vi.unstubAllEnvs();}
 });
});
