import {NextRequest,NextResponse} from 'next/server';
import {secureBffKey,ClubAuthError} from '@/lib/cut-club/memberOtp';
import {readMemberReferral} from '@/lib/referrals/memberReferralRead';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers});
export async function GET(req:NextRequest){
  if(!secureBffKey(req.headers.get('authorization')))return reply({ok:false,code:'UNAUTHORIZED'},401);
  if(process.env.CUT_CLUB_PERMANENT_REFERRALS_ENABLED!=='true')return reply({ok:false,code:'REFERRALS_NOT_RELEASED'},503);
  try{
    const referral=await readMemberReferral(req.headers.get('x-cut-club-session'));
    if(!referral)return reply({ok:false,code:'SESSION_REQUIRED'},401);
    return reply({ok:true,referral});
  }catch(err){
    if(err instanceof ClubAuthError)return reply({ok:false,code:err.code},err.status);
    return reply({ok:false,code:'REFERRALS_UNAVAILABLE'},503);
  }
}
