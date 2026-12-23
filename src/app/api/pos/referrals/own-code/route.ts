import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {parseSqlClientId} from '@/lib/referrals/referralPreviewPolicy';
import {posOwnReferralCodeEnabled,readPosOwnReferralCode} from '@/lib/referrals/posOwnReferralCode';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});
/** Read only: the selected customer's own permanent referral code, for the cashier to hand over. */
export async function GET(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 if(!posOwnReferralCodeEnabled())return reply({ok:false,code:'REFERRALS_NOT_READY'},503);
 const clientId=parseSqlClientId(req.nextUrl.searchParams.get('clientId'));
 if(clientId===null)return reply({ok:false,code:'INVALID_CLIENT'},400);
 try{
  const own=await readPosOwnReferralCode({tenantId:auth.tenantId,clientId});
  if(!own)return reply({ok:false,code:'NOT_FOUND'},404);
  return reply({ok:true,clientId,...own});
 }catch{return reply({ok:false,code:'REFERRAL_OWN_CODE_FAILED'},503);}
}
