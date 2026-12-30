import { NextRequest,NextResponse } from 'next/server';
import { getPool,sql } from '@/lib/db';
import { secureBffKey } from '@/lib/cut-club/memberOtp';
import { bindMemberCancellation,MemberCancellationAdmissionError } from '@/lib/booking/memberBookingCancellationGuard';
import { previewRegularMemberBookingInTx,moveRegularMemberBookingInTx } from '@/lib/bookingRescheduleCore';
import { mintMemberRescheduleOffer,verifyMemberRescheduleOffer } from '@/lib/booking/memberRescheduleOffer';
import { buildSchedulingPortHooksForActor } from '@/lib/bookingSchedulingComposition';
import { isBusinessDateString,isHhmm } from '@/lib/booking/domain/BusinessDate';
import { isBookingSlotClaimsEnforced } from '@/lib/booking/claims/BookingSlotClaimFlags';
import {cutScopedClaimsModeConfigured,cutScopedClaimsRequested} from '@/lib/booking/claims/cutScopedClaimsPolicy';
import { ScheduleConflictError } from '@/lib/scheduleIntegrity';
import { isSlotClaimConflictError } from '@/lib/booking/claims/BookingSlotClaimTypes';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
const reply=(body:unknown,status:number)=>NextResponse.json(body,{status,headers});
const invalid=()=>reply({ok:false,code:'INVALID_REQUEST'},400);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export async function POST(req:NextRequest){
  if(!secureBffKey(req.headers.get('authorization')))return reply({ok:false,code:'UNAUTHORIZED'},401);
  if(new URL(req.url).search)return invalid();
  // Explicit release gate. Never turn on merely by introducing this route.
  if(process.env.CUT_CLUB_MEMBER_RESCHEDULE_ENABLED!=='true'||(!isBookingSlotClaimsEnforced()&&!cutScopedClaimsModeConfigured()))return reply({ok:false,code:'RESCHEDULE_UNAVAILABLE'},503);
  const token=req.headers.get('x-cut-club-session');
  if(!token)return reply({ok:false,code:'SESSION_REQUIRED'},401);
  const raw=await req.json().catch(()=>null);
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return invalid();
  const b=raw as Record<string,unknown>;
  if(typeof b.code!=='string'||!/^BK-[A-Z0-9]{4,24}$/.test(b.code))return invalid();
  const code=b.code;
  const preview=b.action==='preview';
  if(preview){
    if(Object.keys(b).some(k=>!['action','code','workDate','time','dayOffset'].includes(k))||
       typeof b.workDate!=='string'||!isBusinessDateString(b.workDate)||typeof b.time!=='string'||!isHhmm(b.time)||
       (b.dayOffset!==0&&b.dayOffset!==1))return invalid();
  }else if(b.action!=='confirm'||Object.keys(b).some(k=>!['action','code','offerToken','requestId'].includes(k))||
      typeof b.offerToken!=='string'||b.offerToken.length>2048||!uuid(b.requestId))return invalid();
  try{
    const member=await bindMemberCancellation(token);
    if(!isBookingSlotClaimsEnforced()&&!cutScopedClaimsRequested(member.tenantId))return reply({ok:false,code:'RESCHEDULE_UNAVAILABLE'},503);
    const hooks=await buildSchedulingPortHooksForActor({actorType:'customer',actorId:member.accountId,tenantId:member.tenantId,membershipId:null,viewLocationId:null});
    const verified=preview?null:verifyMemberRescheduleOffer(member,b.offerToken);
    if(verified&&verified.approvedOffer.bookingCode!==code)return invalid();
    const pool=await getPool(),tx=new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try{
      if(preview){
        const offer=await previewRegularMemberBookingInTx(tx,{member,bookingCode:code,
          workDate:b.workDate as string,time:b.time as string,dayOffset:b.dayOffset as 0|1,schedulingPortHooks:hooks});
        const signed=mintMemberRescheduleOffer(member,offer);
        await tx.rollback();
        return reply({ok:true,preview:{code,date:offer.workDate,time:offer.time,dayOffset:offer.dayOffset,
          durationMinutes:(offer.endMs-offer.startMs)/60000,offerToken:signed.token,expiresAtMs:signed.expiresAtMs}},200);
      }
      if(!verified)throw Error('OFFER_INVALID');
      const result=await moveRegularMemberBookingInTx(tx,{member,bookingCode:code,requestKey:(b.requestId as string).toLowerCase(),...verified,schedulingPortHooks:hooks});
      await tx.commit();
      // No new external send here: the committed canonical outbox is authoritative.
      if(!result.replay){
        try{const {invalidatePublicBookingAvailabilityCache}=await import('@/lib/booking/publicBookingAvailability');invalidatePublicBookingAvailabilityCache();}catch{/* optional cache only */}
      }
      return reply({ok:true,reschedule:{code,status:'confirmed',date:result.receipt.workDate,time:verified.approvedOffer.time,
        dayOffset:result.receipt.dayOffset,idempotentReplay:result.replay}},200);
    }catch(err){try{await tx.rollback();}catch{}throw err;}
  }catch(err){
    if(err instanceof MemberCancellationAdmissionError){
      if(err.code==='BOOKING_NOT_FOUND_OR_UNAUTHORIZED')return reply({ok:false,code:'BOOKING_NOT_FOUND_OR_UNAUTHORIZED'},404);
      return reply({ok:false,code:'RESCHEDULE_REQUIRES_STAFF'},409);
    }
    if(err instanceof ScheduleConflictError||isSlotClaimConflictError(err))return reply({ok:false,code:'SLOT_UNAVAILABLE'},409);
    const code=err instanceof Error?err.message:'';
    if(code==='NOT_AUTHORIZED')return reply({ok:false,code:'BOOKING_NOT_FOUND_OR_UNAUTHORIZED'},404);
    if(code==='REPLAY_STALE')return reply({ok:false,code:'RESCHEDULE_REFRESH_REQUIRED'},409);
    if(['OFFER_INVALID','OFFER_CHANGED','INVALID_SLOT','WINDOW_CLOSED','NOT_EDITABLE','REVIEW_REQUIRED','TARGET_POLICY_UNPROVEN','CLAIMS_UNPROVEN','IDEMPOTENCY_CONFLICT'].includes(code))
      return reply({ok:false,code:'RESCHEDULE_REQUIRES_REVIEW'},409);
    return reply({ok:false,code:'RESCHEDULE_UNAVAILABLE'},503);
  }
}
