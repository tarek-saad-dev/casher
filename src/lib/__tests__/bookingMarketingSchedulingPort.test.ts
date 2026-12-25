import { describe, expect, it, vi } from 'vitest';
const write = vi.hoisted(() => vi.fn(async (_input:unknown) => ({httpStatus:201,body:{ok:true}})));
vi.mock('@/lib/booking/publicBookingCreate', () => ({createPublicBooking:write}));
vi.mock('@/apps/booking/application/holdBooking', () => ({namespacedHoldKey:(tenant:string,key:string)=>'t:'+tenant+':'+key}));
import { createBooking, type CreateBookingInput } from '@/apps/booking/application/createBooking';

describe('scheduling port attribution forwarding', () => {
  it('preserves metadata at the single writer and namespaces identical keys by authoritative tenant', async () => {
    const marketingAttribution = {version:1,firstTouch:{source:'google'},lastTouch:{source:'google'}};
    const input = {clientRequestId:'same-request',idempotencyKeyHeader:'same-request',marketingAttribution,schedulingPortHooks:{}} as unknown as CreateBookingInput;
    write.mockClear();
    for (const tenantId of ['tenant-a','tenant-b']) await createBooking({...input,tenantId});
    expect(write).toHaveBeenCalledTimes(2);
    for (const [index,tenantId] of ['tenant-a','tenant-b'].entries()) {
      expect(write.mock.calls[index][0]).toMatchObject({tenantId,marketingAttribution,clientRequestId:'t:'+tenantId+':same-request',idempotencyKeyHeader:'t:'+tenantId+':same-request',suppressNotification:true});
    }
  });
});
