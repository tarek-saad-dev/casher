import { describe, expect, it, vi } from 'vitest';
import { prepareBookingMarketingJson } from '@/lib/booking/prepareBookingMarketingJson';
const now = Date.UTC(2026, 11, 7, 10);
const touch = { source:'google', medium:'organic', campaign:'gbp_gleem', landingPath:'/branches/gleem', capturedAt:now };
const value = { version:1, firstTouch:touch, lastTouch:touch };
describe('optional booking attribution readiness', () => {
  it('does not query SQL when disabled, malformed or internal', async () => {
    const schemaReady = vi.fn(async () => true);
    for (const extra of [{enabled:false}, {value:null}, {purpose:'internal_preview'}, {bookingSource:'admin'}, {bookingSource:'operations'}]) {
      expect(await prepareBookingMarketingJson({enabled:true,value,now,schemaReady,...extra})).toBeNull();
    }
    expect(schemaReady).not.toHaveBeenCalled();
  });
  it('omits attribution on missing schema or readiness failure', async () => {
    const schemaReady = vi.fn(async () => false);
    expect(await prepareBookingMarketingJson({enabled:true,value,now,schemaReady})).toBeNull();
    expect(await prepareBookingMarketingJson({enabled:true,value,now,schemaReady:async()=>{throw new Error('offline')}})).toBeNull();
  });
  it('returns bounded normalized JSON only after readiness', async () => {
    const schemaReady = vi.fn(async () => true);
    const json = await prepareBookingMarketingJson({enabled:true,value,now,schemaReady});
    expect(JSON.parse(json!)).toEqual(value);
    expect(json!.length).toBeLessThanOrEqual(1024);
    expect(schemaReady).toHaveBeenCalledTimes(1);
  });
});
