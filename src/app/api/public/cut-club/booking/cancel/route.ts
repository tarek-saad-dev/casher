import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { secureBffKey } from '@/lib/cut-club/memberOtp';
import { bindMemberCancellation, MemberCancellationAdmissionError, memberCancellationCapabilityEnabled } from '@/lib/booking/memberBookingCancellationGuard';
import { cancelPublicBooking, PublicBookingCancelError } from '@/lib/booking/publicBookingCancellation';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
const reply=(body:unknown,status:number)=>NextResponse.json(body,{status,headers});
export async function POST(req:NextRequest) {
 if (!secureBffKey(req.headers.get('authorization'))) return reply({ok:false,code:'UNAUTHORIZED'},401);
 if (!memberCancellationCapabilityEnabled()) return reply({ok:false,code:'CANCELLATION_UNAVAILABLE'},503);
 if (new URL(req.url).search) return reply({ok:false,code:'INVALID_REQUEST'},400);
 try {
  const token=req.headers.get('x-cut-club-session');
  if (!token) return reply({ok:false,code:'SESSION_REQUIRED'},401);
  const body:unknown=await req.json().catch(()=>null);
  if(!body || typeof body!=='object' || Array.isArray(body)) return reply({ok:false,code:'INVALID_REQUEST'},400);
  const b=body as Record<string,unknown>;
  if(Object.keys(b).some(k=>!['code','requestId'].includes(k)) ||
     typeof b.code!=='string'|| !/^[A-Z0-9-]{4,32}$/.test(b.code) ||
     typeof b.requestId!=='string'|| !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.requestId))
    return reply({ok:false,code:'INVALID_REQUEST'},400);
  const member=await bindMemberCancellation(token);
  const key='member-cancel:'+createHash('sha256').update(JSON.stringify([member.tenantId,member.accountId,b.code,b.requestId.toLowerCase()])).digest('hex');
  const result=await cancelPublicBooking({code:b.code,tenantId:member.tenantId,phone:member.phone,memberBinding:member,idempotencyKey:key,reasonCode:'customer_changed_plans'});
  return reply({ok:true,cancellation:{code:result.body.cancellation.code,status:'cancelled',cancelledAt:result.body.cancellation.cancelledAt,idempotentReplay:result.body.cancellation.idempotentReplay}},200);
 }catch(err){
  if(err instanceof MemberCancellationAdmissionError || err instanceof PublicBookingCancelError){
   if(err.code==='BOOKING_NOT_FOUND_OR_UNAUTHORIZED') return reply({ok:false,code:'BOOKING_NOT_FOUND_OR_UNAUTHORIZED'},404);
   if(['BOOKING_CANCELLATION_WINDOW_CLOSED','BOOKING_CANCELLATION_REQUIRES_STAFF','BOOKING_HAS_PAYMENT','BOOKING_NOT_CANCELLABLE','BOOKING_ALREADY_IN_SERVICE','BOOKING_ALREADY_COMPLETED'].includes(err.code)) return reply({ok:false,code:err.code},409);
  }
  return reply({ok:false,code:'CANCELLATION_UNAVAILABLE'},503);
 }
}
