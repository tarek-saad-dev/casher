import {NextRequest,NextResponse} from 'next/server';
import {requireAdmin,isAuthResult} from '@/lib/api-auth';
import {DraftError} from '@/lib/referrals/programDraftContract';
import {parseProgramId} from '@/lib/referrals/programLifecycle';
import {programAnalyticsEnabled,readAdminReferralProgramAnalytics} from '@/lib/referrals/programAnalyticsAdmin';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
export async function GET(req:NextRequest){
 const auth=await requireAdmin();if(!isAuthResult(auth))return auth;
 if(!programAnalyticsEnabled())return reply({ok:false,code:'ANALYTICS_DISABLED'},503);
 try{
  const q=req.nextUrl.searchParams;
  if(q.getAll('programId').length!==1||q.getAll('month').length!==1||
   [...q.keys()].some(k=>k!=='programId'&&k!=='month'))throw new DraftError('ANALYTICS_INVALID_QUERY',400);
  const id=parseProgramId(q.get('programId')),month=q.get('month')??'';
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month.startsWith('0000'))throw new DraftError('ANALYTICS_INVALID_MONTH',400);
  return reply({ok:true,report:await readAdminReferralProgramAnalytics(auth.tenantId,id,month)});
 }catch(e){return e instanceof DraftError?reply({ok:false,code:e.code},e.status):reply({ok:false,code:'ANALYTICS_UNAVAILABLE'},503);}
}
