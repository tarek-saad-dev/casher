import {describe,it,expect} from 'vitest';
import {administrativePhase,nextLifecycleEvent,parseLifecycleCommand} from '@/lib/referrals/programLifecycle';
import {permanentReferralPreset} from '@/lib/referrals/programRules';
const id='12345678-1234-1234-1234-123456789ABC';
const command=parseLifecycleCommand({programId:id,expectedRevision:0,programVersion:1,action:'APPROVE'});
const {tenantId,programId,version,enabled,...rules}=permanentReferralPreset('simulation');
describe('administrative referral program lifecycle',()=>{
 it('normalizes identity and approves only the newest immutable revision',()=>{
  expect(command.programId).toBe(id.toLowerCase());
  expect(()=>nextLifecycleEvent(null,2,command)).toThrow('VERSION_CONFLICT');
  expect(nextLifecycleEvent(null,1,command)).toEqual({revision:1,programVersion:1,state:'APPROVED'});
 });
 it('pauses, resumes and ends with exact expected revision',()=>{
  const a=nextLifecycleEvent(null,1,command);
  const p=nextLifecycleEvent(a,2,{...command,expectedRevision:1,action:'PAUSE'});
  expect(p).toEqual({revision:2,programVersion:1,state:'PAUSED'});
  expect(()=>nextLifecycleEvent(p,2,{...command,expectedRevision:1,action:'RESUME'})).toThrow('LIFECYCLE_CONFLICT');
  const r=nextLifecycleEvent(p,2,{...command,expectedRevision:2,action:'RESUME'});
  const e=nextLifecycleEvent(r,2,{...command,expectedRevision:3,action:'END'});
  expect(e.state).toBe('ENDED');
  expect(()=>nextLifecycleEvent(e,2,{...command,expectedRevision:4,programVersion:2})).toThrow('PROGRAM_ENDED');
 });
 it('distinguishes administrative scheduling from actual financial activation',()=>{
  const a=nextLifecycleEvent(null,1,command);
  const dated={...rules,startsAtUtc:'2026-12-01T00:00:00Z',endsAtUtc:'2027-01-01T00:00:00Z'};
  expect(administrativePhase(a,dated,Date.parse('2026-11-30T23:59:59Z'))).toBe('SCHEDULED');
  expect(administrativePhase(a,dated,Date.parse('2026-12-01T00:00:00Z'))).toBe('IN_WINDOW');
  expect(administrativePhase(a,dated,Date.parse('2027-01-01T00:00:00Z'))).toBe('EXPIRED');
 });
 it('rejects injected scope, invalid action, and missing revision',()=>{
  expect(()=>parseLifecycleCommand({...command,tenantId:'other'})).toThrow();
  expect(()=>parseLifecycleCommand({...command,action:'ACTIVATE_FINANCIAL'})).toThrow();
  expect(()=>parseLifecycleCommand({...command,expectedRevision:null})).toThrow();
 });
});
