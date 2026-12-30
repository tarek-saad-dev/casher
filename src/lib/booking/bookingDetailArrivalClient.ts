import {fetchWithTimeout} from '@/lib/fetchWithTimeout';
/** Only used after the signed detail response advertises the hard-latched mode.
 * No fallback: an error or timeout must never create a second arrival/queue. */
export async function submitScopedBookingDetailArrival(bookingId:string,fetcher:typeof fetchWithTimeout=fetchWithTimeout):Promise<{ok:true;ticketCode:string}|{ok:false;error:string}>{
 if(!/^\d+$/.test(bookingId)||!Number.isSafeInteger(Number(bookingId))||Number(bookingId)<1)return {ok:false,error:'معرف الحجز غير صالح'};
 try{
  const response=await fetcher('/api/operations/bookings/'+bookingId+'/arrive',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({priority:1})});
  const data=await response.json();
  if(!response.ok||data?.ok!==true||!Number.isSafeInteger(data.queueTicketId)||data.queueTicketId<1||typeof data.ticketCode!=='string'||!data.ticketCode.trim())return {ok:false,error:'تعذر استقبال الحجز؛ لم يتم إنشاء محاولة بديلة'};
  return {ok:true,ticketCode:data.ticketCode};
 }catch{return {ok:false,error:'تعذر التحقق من استقبال الحجز؛ حدّث الصفحة قبل المحاولة مجددًا'};}
}
