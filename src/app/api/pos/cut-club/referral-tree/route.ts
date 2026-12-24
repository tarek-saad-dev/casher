import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {parseSqlClientId} from '@/lib/referrals/referralPreviewPolicy';
import {referralTreeEnabled} from '@/lib/referrals/tree/treeSettings';
import {readPosReferralTree} from '@/lib/referrals/tree/treeRead';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});
/** Read only: the selected customer's referral tree in numbers, for the cashier. */
export async function GET(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 if(!referralTreeEnabled())return reply({ok:false,code:'TREE_NOT_READY'},503);
 const clientId=parseSqlClientId(req.nextUrl.searchParams.get('clientId'));
 if(clientId===null)return reply({ok:false,code:'INVALID_CLIENT'},400);
 try{
  const tree=await readPosReferralTree({tenantId:auth.tenantId,clientId});
  if(!tree)return reply({ok:false,code:'NOT_FOUND'},404);
  return reply({ok:true,clientId,tree});
 }catch{return reply({ok:false,code:'TREE_READ_FAILED'},503);}
}
