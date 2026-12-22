import {NextRequest,NextResponse} from 'next/server';
import {parseMemberDynamicRewardsResponse} from '@/lib/cut-club/memberRewardReadContract';
import {secureBffKey,ClubAuthError} from '@/lib/cut-club/memberOtp';
import {memberDynamicRewardsReadEnabled,readMemberDynamicRewards} from '@/lib/referrals/memberDynamicRewardsRead';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{
 'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'}});
export async function GET(req:NextRequest){
 if(!secureBffKey(req.headers.get('authorization')))return reply({ok:false,code:'UNAUTHORIZED'},401);
 if(!memberDynamicRewardsReadEnabled())return reply({ok:false,code:'DYNAMIC_REWARDS_NOT_RELEASED'},503);
 try{
  const result=await readMemberDynamicRewards(req.headers.get('x-cut-club-session'));
  if(!result)return reply({ok:false,code:'SESSION_REQUIRED'},401);
  return reply(parseMemberDynamicRewardsResponse({ok:true,...result}));
 }catch(e){
  if(e instanceof ClubAuthError)return reply({ok:false,code:e.code},e.status);
  return reply({ok:false,code:'DYNAMIC_REWARDS_UNAVAILABLE'},503);
 }
}
export async function POST(){return reply({ok:false,code:'REWARD_PURCHASE_NOT_RELEASED'},403);}
export async function OPTIONS(){return reply({ok:false,code:'REWARD_PURCHASE_NOT_RELEASED'},403);}
