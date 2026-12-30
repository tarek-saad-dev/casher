import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {NextRequest} from 'next/server';
import type {ConnectionPool} from 'mssql';
const calls=vi.hoisted(()=>({db:vi.fn(),config:vi.fn(),fetch:vi.fn()}));
vi.mock('@/lib/db',async()=>({getPool:calls.db,getLocalPool:calls.db,sql:(await import('mssql')).default}));
vi.mock('@/lib/integrations/drvowaConfig',()=>({getDrvowaIntegrationConfig:calls.config}));
import {POST as start} from '@/app/api/public/cut-club/auth/message-confirmation/start/route';
import {POST as poll} from '@/app/api/public/cut-club/auth/message-confirmation/poll/route';
import {POST as cancel} from '@/app/api/public/cut-club/auth/message-confirmation/cancel/route';
import {GET as mode} from '@/app/api/public/cut-club/auth/mode/route';
import {createCanonicalMessageWriter} from '../cut-club/messageConfirmationDraftWriter';
import {digestToken} from '../cut-club/memberOtp';
import {isCutClubDualRuntimeReleased} from '../cut-club/messageConfirmationRuntimeGate';
const key='synthetic-key-for-off-contract-0123456789';
const req=(body:string,auth=true,method='POST')=>new NextRequest('https://synthetic.invalid/api/public/cut-club/auth/message-confirmation',{
 method,headers:auth?{Authorization:'Bearer '+key,'Content-Type':'application/json'}:{'Content-Type':'application/json'},...(method==='POST'?{body}:{})
});
beforeEach(()=>{
 vi.stubEnv('CUT_CLUB_MEMBER_WALLET_ENABLED','true');vi.stubEnv('CUT_CLUB_BFF_SHARED_KEY',key);
 vi.stubEnv('CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED','true');vi.stubEnv('CUT_CLUB_OTP_DISABLED','false');
 vi.stubGlobal('fetch',calls.fetch);calls.db.mockReset();calls.config.mockReset();calls.fetch.mockReset();
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe('canonical CUT CLUB v2 route shells are hard OFF',()=>{
 it.each([start,poll,cancel])('refuses unsigned and signed body before DB, provider, or JSON parse',async route=>{
  expect((await route(req('invalid JSON',false))).status).toBe(401);
  const signed=await route(req('invalid JSON'));expect(signed.status).toBe(503);
  expect(await signed.json()).toEqual({ok:false,code:'MESSAGE_CONFIRMATION_UNAVAILABLE'});
  expect(signed.headers.get('cache-control')).toContain('no-store');
  expect(calls.db).not.toHaveBeenCalled();expect(calls.config).not.toHaveBeenCalled();expect(calls.fetch).not.toHaveBeenCalled();
 });
 it('reports existing OTP mode and never advertises alternate/mapping even with old env flag',async()=>{
  expect(await (await mode(req('',true,'GET'))).json()).toEqual({ok:true,otpRequired:true,messageConfirmationAvailable:false});
  vi.stubEnv('CUT_CLUB_OTP_DISABLED','true');
  expect(await (await mode(req('',true,'GET'))).json()).toEqual({ok:true,otpRequired:false,messageConfirmationAvailable:false});
  expect(calls.db).not.toHaveBeenCalled();expect(calls.config).not.toHaveBeenCalled();expect(calls.fetch).not.toHaveBeenCalled();
 });
 it('canonical writer remains hard disabled and digest format remains byte-compatible',()=>{
  expect(isCutClubDualRuntimeReleased()).toBe(false);
  expect(()=>createCanonicalMessageWriter(null as unknown as ConnectionPool)).toThrow('MESSAGE_CONFIRMATION_UNAVAILABLE');
  const token='synthetic-member-token';
  expect(digestToken(token)).toBe(createHash('sha256').update('cutclub-member-session-v1:').update(token).digest('hex'));
 });
});
