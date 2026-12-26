import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {posOwnReferralCodeEnabled} from '@/lib/referrals/posOwnReferralCode';
import {ReferralActivationDeniedError} from '@/lib/referrals/referralCodeActivation.service';
import {activatePosReferrerCode,posReferrerActivationEnabled,PosReferrerActivationError} from '@/lib/referrals/posReferrerSearch';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});
/** Issues the picked friend's own referral code when they have a fully paid visit but no code yet. Code only: no claim, voucher or money. */
export async function POST(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 if(!posOwnReferralCodeEnabled()||!posReferrerActivationEnabled())return reply({ok:false,code:'REFERRALS_NOT_READY'},503);
 const body=await req.json().catch(()=>null) as {clientId?:unknown}|null;
 const id=body?.clientId;
 if(typeof id!=='number'||!Number.isSafeInteger(id)||id<=0||id>2_147_483_647)return reply({ok:false,code:'INVALID_CLIENT'},400);
 try{return reply({ok:true,clientId:id,code:await activatePosReferrerCode({tenantId:auth.tenantId,referrerClientId:id})});}
 catch(e){
  if(e instanceof ReferralActivationDeniedError)return reply({ok:false,code:'PAID_VISIT_REQUIRED'},409);
  if(e instanceof PosReferrerActivationError)return reply({ok:false,code:e.code},e.code==='NOT_FOUND'?404:409);
  return reply({ok:false,code:'REFERRER_ACTIVATION_FAILED'},503);
 }
}
