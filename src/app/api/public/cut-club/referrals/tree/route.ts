import {NextRequest,NextResponse} from 'next/server';
import {secureBffKey,ClubAuthError} from '@/lib/cut-club/memberOtp';
import {referralTreeEnabled} from '@/lib/referrals/tree/treeSettings';
import {readMemberReferralTree} from '@/lib/referrals/tree/treeRead';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers});
/** Trusted BFF GET only. Identity comes from the opaque member session alone. */
export async function GET(req:NextRequest){
 if(!secureBffKey(req.headers.get('authorization')))return reply({ok:false,code:'UNAUTHORIZED'},401);
 if(!referralTreeEnabled())return reply({ok:false,code:'TREE_NOT_RELEASED'},503);
 try{
  const tree=await readMemberReferralTree(req.headers.get('x-cut-club-session'));
  if(!tree)return reply({ok:false,code:'SESSION_REQUIRED'},401);
  return reply({ok:true,tree});
 }catch(err){
  if(err instanceof ClubAuthError)return reply({ok:false,code:err.code},err.status);
  return reply({ok:false,code:'TREE_UNAVAILABLE'},503);
 }
}
