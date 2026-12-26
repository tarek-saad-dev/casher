import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {parseSqlClientId} from '@/lib/referrals/referralPreviewPolicy';
import {posOwnReferralCodeEnabled} from '@/lib/referrals/posOwnReferralCode';
import {parseReferrerQuery,searchPosReferrers} from '@/lib/referrals/posReferrerSearch';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{'Cache-Control':'private, no-store'}});
/** Read only: find the friend who sent this customer, by phone or name, so the cashier needs no code. */
export async function GET(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 if(!posOwnReferralCodeEnabled())return reply({ok:false,code:'REFERRALS_NOT_READY'},503);
 const query=parseReferrerQuery(req.nextUrl.searchParams.get('q'));
 if(!query)return reply({ok:false,code:'QUERY_TOO_SHORT'},400);
 const raw=req.nextUrl.searchParams.get('clientId');
 const exclude=raw?parseSqlClientId(raw):null;
 if(raw&&exclude===null)return reply({ok:false,code:'INVALID_CLIENT'},400);
 try{return reply({ok:true,matches:await searchPosReferrers({tenantId:auth.tenantId,query,excludeClientId:exclude})});}
 catch{return reply({ok:false,code:'REFERRER_SEARCH_FAILED'},503);}
}
