import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {parseSqlClientId} from '@/lib/referrals/referralPreviewPolicy';
import {cutClubGemsEnabled,readClientGems} from '@/lib/cut-club/gems';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});
/** Read only: the selected customer's CUT CLUB gems and the tier they reach, for the cashier. */
export async function GET(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 if(!cutClubGemsEnabled())return reply({ok:false,code:'GEMS_NOT_READY'},503);
 const clientId=parseSqlClientId(req.nextUrl.searchParams.get('clientId'));
 if(clientId===null)return reply({ok:false,code:'INVALID_CLIENT'},400);
 try{
  const g=await readClientGems({tenantId:auth.tenantId,clientId});
  if(!g)return reply({ok:false,code:'NOT_FOUND'},404);
  return reply({ok:true,clientId,gems:g.gems,gemTier:g.gemTier,gemTierName:g.gemTierName,nextTier:g.nextTier,
   currentTierName:g.currentTierName,effectiveTierName:g.effectiveTierName,raisedByGems:g.raisedByGems,
   history:g.history.slice(0,5),
   ...(g.gemsAvailable!==undefined?{gemsSpent:g.gemsSpent,gemsAvailable:g.gemsAvailable}:{})});
 }catch{return reply({ok:false,code:'GEMS_READ_FAILED'},503);}
}
