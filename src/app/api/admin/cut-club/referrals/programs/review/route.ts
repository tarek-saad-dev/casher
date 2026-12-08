import {NextRequest,NextResponse} from 'next/server';
import {requireAdmin,isAuthResult} from '@/lib/api-auth';
import {DraftError} from '@/lib/referrals/programDraftContract';
import {parseProgramId} from '@/lib/referrals/programLifecycle';
import {parseReviewThresholds} from '@/lib/referrals/programReviewContract';
import {programReviewEnabled,readAdminReferralReview} from '@/lib/referrals/programReviewAdmin';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
export async function GET(req:NextRequest){
 const auth=await requireAdmin();if(!isAuthResult(auth))return auth;
 if(!programReviewEnabled())return reply({ok:false,code:'REVIEW_DISABLED'},503);
 try{
  const q=req.nextUrl.searchParams,keys=['programId','month','minimumClaims','reversalRateBps','dailyBurstClaims'];
  if(keys.some(k=>q.getAll(k).length!==1)||[...q.keys()].some(k=>!keys.includes(k)))throw new DraftError('REVIEW_INVALID_QUERY',400);
  const programId=parseProgramId(q.get('programId')),monthKey=q.get('month')??'';
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)||monthKey.startsWith('0000'))throw new DraftError('REVIEW_INVALID_MONTH',400);
  let thresholds;try{thresholds=parseReviewThresholds({minimumClaims:q.get('minimumClaims'),reversalRateBps:q.get('reversalRateBps'),dailyBurstClaims:q.get('dailyBurstClaims')});}
  catch{throw new DraftError('REVIEW_INVALID_THRESHOLDS',400);}
  return reply({ok:true,review:await readAdminReferralReview({tenantId:auth.tenantId,programId,monthKey,thresholds})});
 }catch(e){return e instanceof DraftError?reply({ok:false,code:e.code},e.status):reply({ok:false,code:'REVIEW_UNAVAILABLE'},503);}
}
