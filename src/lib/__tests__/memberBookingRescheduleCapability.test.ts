import {beforeEach,describe,expect,it,vi} from 'vitest';
const fake=vi.hoisted(()=>({pool:vi.fn(),begin:vi.fn(),rollback:vi.fn(),proof:vi.fn()}));
vi.mock('@/lib/db',()=>({getPool:fake.pool,sql:{Transaction:class{begin=fake.begin;rollback=fake.rollback;},ISOLATION_LEVEL:{SERIALIZABLE:'SERIALIZABLE'}}}));
vi.mock('@/lib/bookingRescheduleCore',()=>({readRegularMemberRescheduleCapabilityInTx:fake.proof}));
import {memberRescheduleCapabilityEnabled,readMemberRescheduleCapabilities} from '@/lib/booking/memberBookingRescheduleCapability';
const binding={sessionToken:'opaque',accountId:'a',tenantId:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',clientId:1,phone:'01012345678'};
const env={CUT_CLUB_MEMBER_RESCHEDULE_ENABLED:'true',BOOKING_V2_SLOT_CLAIMS_MODE:'enforce'} as unknown as NodeJS.ProcessEnv;
const rows=[{bookingId:1,code:'BK-AAAA'},{bookingId:2,code:'BK-BBBB'},{bookingId:3,code:'BK-CCCC'},{bookingId:4,code:'BK-DDDD'},{bookingId:5,code:'BK-EEEE'}];
describe('reschedule capability bounded read-only wrapper',()=>{
 beforeEach(()=>{fake.pool.mockReset().mockResolvedValue({});fake.begin.mockReset().mockResolvedValue(undefined);fake.rollback.mockReset().mockResolvedValue(undefined);fake.proof.mockReset().mockResolvedValue(true);});
 it('requires both explicit capability and enforced claims, no SQL access while off',async()=>{
   expect(memberRescheduleCapabilityEnabled({} as unknown as NodeJS.ProcessEnv)).toBe(false);
   expect(memberRescheduleCapabilityEnabled({CUT_CLUB_MEMBER_RESCHEDULE_ENABLED:'true',BOOKING_V2_SLOT_CLAIMS_MODE:'shadow'} as unknown as NodeJS.ProcessEnv)).toBe(false);
   expect(memberRescheduleCapabilityEnabled(env)).toBe(true);
   expect(await readMemberRescheduleCapabilities(binding,rows,{} as unknown as NodeJS.ProcessEnv)).toEqual(new Set());
   expect(fake.pool).not.toHaveBeenCalled();
 });
 it('caps scoped candidates to three and always rolls back the dedicated transaction',async()=>{
   fake.proof.mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(Error('fixture timeout'));
   expect(await readMemberRescheduleCapabilities(binding,rows,env)).toEqual(new Set([1]));
   expect(fake.begin).toHaveBeenCalledTimes(3);expect(fake.rollback).toHaveBeenCalledTimes(3);expect(fake.proof).toHaveBeenCalledTimes(3);
   expect(fake.proof.mock.calls.map(x=>x[2])).toEqual(['BK-AAAA','BK-BBBB','BK-CCCC']);
   expect(fake.begin).toHaveBeenCalledWith('SERIALIZABLE');
   expect(fake.proof.mock.calls[0][1]).toBe(binding);expect(fake.proof.mock.calls.map(x=>x[3])).toEqual([1,2,3]);
 });
 it('fails closed on rollback uncertainty and starts no new check',async()=>{
   fake.rollback.mockRejectedValueOnce(Error('fixture cleanup failed'));
   expect(await readMemberRescheduleCapabilities(binding,rows,env)).toEqual(new Set());
   expect(fake.begin).toHaveBeenCalledTimes(1);expect(fake.rollback).toHaveBeenCalledTimes(1);
 });
 it('skips duplicate/invalid selectors without suppressing another exact row',async()=>{
   expect(await readMemberRescheduleCapabilities(binding,[rows[0],{...rows[1],code:'BK-0000'},rows[2],{...rows[2],code:'BK-FFFF'}],env)).toEqual(new Set([1]));
   expect(fake.proof).toHaveBeenCalledTimes(1);
 });
});
