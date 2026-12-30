import {describe,it,expect,vi} from 'vitest';
import {submitScopedBookingDetailArrival} from '../bookingDetailArrivalClient';
import type {fetchWithTimeout} from '@/lib/fetchWithTimeout';
describe('scoped detail arrival client',()=>{
 it('one canonical POST and never a legacy status or separate queue mutation',async()=>{
   const fetcher=vi.fn<typeof fetchWithTimeout>().mockResolvedValue(new Response(JSON.stringify({ok:true,queueTicketId:77,ticketCode:'Q77'}),{status:201}));
   expect(await submitScopedBookingDetailArrival('52',fetcher)).toEqual({ok:true,ticketCode:'Q77'});
   expect(fetcher).toHaveBeenCalledTimes(1);expect(fetcher).toHaveBeenCalledWith('/api/operations/bookings/52/arrive',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({priority:1})});
 });
 it('no fallback for refusal, invalid success, network timeout or malformed ID',async()=>{
   const fetcher=vi.fn<typeof fetchWithTimeout>();
   fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ok:false}),{status:409})).mockResolvedValueOnce(new Response(JSON.stringify({ok:true,queueTicketId:null}),{status:200})).mockRejectedValueOnce(Error('fixture timeout'));
   expect((await submitScopedBookingDetailArrival('52',fetcher)).ok).toBe(false);
   expect((await submitScopedBookingDetailArrival('52',fetcher)).ok).toBe(false);
   expect((await submitScopedBookingDetailArrival('52',fetcher)).ok).toBe(false);
   expect((await submitScopedBookingDetailArrival('52/other',fetcher)).ok).toBe(false);
   expect(fetcher).toHaveBeenCalledTimes(3);for(const call of fetcher.mock.calls)expect(call[0]).toBe('/api/operations/bookings/52/arrive');
 });
});
