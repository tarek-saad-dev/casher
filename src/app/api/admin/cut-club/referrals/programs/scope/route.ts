import {NextResponse} from 'next/server';
import {requireAdmin,isAuthResult} from '@/lib/api-auth';
import {draftManagementEnabled,listReferralDraftScope} from '@/lib/referrals/programDraftRepository';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
export async function GET(){
  const auth=await requireAdmin();
  if(!isAuthResult(auth))return auth;
  if(!draftManagementEnabled())return json({ok:false,code:'DRAFTS_DISABLED'},503);
  try{return json({ok:true,...await listReferralDraftScope(auth.tenantId)});}
  catch{return json({ok:false,code:'SCOPE_UNAVAILABLE'},503);}
}
