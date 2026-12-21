import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const mock=vi.hoisted(()=>({getPool:vi.fn(),begin:vi.fn(),commit:vi.fn(),rollback:vi.fn(),selection:vi.fn(),lifecycle:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({getPool:mock.getPool,sql:{ISOLATION_LEVEL:{SERIALIZABLE:4},Transaction:class{
 begin=mock.begin;commit=mock.commit;rollback=mock.rollback;
}}}));
vi.mock('@/lib/referrals/programLifecycleRepository',()=>({lifecycleManagementEnabled:mock.lifecycle}));
vi.mock('@/lib/referrals/programSelectionFixtureRepository',()=>({readReferralProgramSelection:mock.selection}));
import {dynamicPosPreviewEnabled,readDynamicPosPreview} from '@/lib/referrals/dynamicPosPreviewService';
const input={tenantId:'tenant',branchId:1,clientId:7,code:'CUT-0123456789ABCDEF01234567',lines:[{proId:9,sPrice:200,qty:1,bonus:0}]};
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv('REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED','true');mock.lifecycle.mockReturnValue(true);});
afterEach(()=>vi.unstubAllEnvs());
describe('read-only dynamic cashier preview service',()=>{
 it('requires both opt-in and lifecycle before opening SQL',async()=>{
  vi.stubEnv('REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED','');expect(dynamicPosPreviewEnabled()).toBe(false);
  await expect(readDynamicPosPreview(input)).rejects.toMatchObject({code:'DYNAMIC_PREVIEW_DISABLED'});
  vi.stubEnv('REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED','true');mock.lifecycle.mockReturnValue(false);
  await expect(readDynamicPosPreview(input)).rejects.toMatchObject({code:'DYNAMIC_PREVIEW_DISABLED'});
  expect(mock.getPool).not.toHaveBeenCalled();
 });
 it('projects a diagnostic price only and does not expose reward data',async()=>{
  mock.selection.mockResolvedValue({kind:'MATCH',programId:'id',version:1,lifecycleRevision:2,friendDiscountBps:3500,pricing:{subTotal:200,headerDiscountValue:70,grandTotal:130},reward:{additionalAward:2500}});
  expect(await readDynamicPosPreview(input)).toEqual({kind:'MATCH',programId:'id',version:1,lifecycleRevision:2,friendDiscountBps:3500,subtotalMinor:20000,discountMinor:7000,payableMinor:13000,previewOnly:true,financiallyEnabled:false,checkoutAvailable:false});
  expect(mock.begin).toHaveBeenCalledWith(4);expect(mock.commit).toHaveBeenCalledTimes(1);expect(mock.rollback).not.toHaveBeenCalled();
 });
 it('rolls back read transaction on failure',async()=>{
  mock.selection.mockRejectedValue(Error('SELECT_FAILED'));mock.rollback.mockResolvedValue(undefined);
  await expect(readDynamicPosPreview(input)).rejects.toThrow('SELECT_FAILED');expect(mock.rollback).toHaveBeenCalledTimes(1);expect(mock.commit).not.toHaveBeenCalled();
 });
});
