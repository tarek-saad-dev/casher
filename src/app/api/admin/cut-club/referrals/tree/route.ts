import {NextRequest,NextResponse} from 'next/server';
import {isAuthResult,requireAdmin} from '@/lib/api-auth';
import {referralTreeAdminEnabled} from '@/lib/referrals/tree/treeSettings';
import {findTreeClient,readStaffReferralTree,readTopReferralTrees} from '@/lib/referrals/tree/treeRead';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});

/** Read only. ?client=<client id or mobile> for one tree; otherwise the biggest trees and reward totals. */
export async function GET(req:NextRequest){
 const auth=await requireAdmin();if(!isAuthResult(auth))return auth;
 if(!referralTreeAdminEnabled())return reply({ok:false,code:'TREE_NOT_READY'},503);
 const q=(req.nextUrl.searchParams.get('client')??'').slice(0,32);
 try{
  if(!q.trim())return reply({ok:true,...await readTopReferralTrees({tenantId:auth.tenantId})});
  const clientId=await findTreeClient({tenantId:auth.tenantId,query:q});
  if(clientId===null)return reply({ok:false,code:'CLIENT_NOT_FOUND'},404);
  const tree=await readStaffReferralTree({tenantId:auth.tenantId,clientId});
  if(!tree)return reply({ok:false,code:'CLIENT_NOT_FOUND'},404);
  return reply({ok:true,tree});
 }catch{return reply({ok:false,code:'TREE_UNAVAILABLE'},503);}
}
