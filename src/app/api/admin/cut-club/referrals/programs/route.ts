import {NextRequest,NextResponse} from 'next/server';
import {requireAdmin,isAuthResult} from '@/lib/api-auth';
import {DraftError,MAX_DRAFT_BYTES,parseDraftSave} from '@/lib/referrals/programDraftContract';
import {draftManagementEnabled,listReferralDrafts,saveReferralDraft} from '@/lib/referrals/programDraftRepository';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
function failure(e:unknown){
  return e instanceof DraftError?json({ok:false,code:e.code},e.status):json({ok:false,code:'DRAFTS_UNAVAILABLE'},503);
}
export async function GET(){
  const auth=await requireAdmin();
  if(!isAuthResult(auth))return auth;
  if(!draftManagementEnabled())return json({ok:false,code:'DRAFTS_DISABLED'},503);
  try{return json({ok:true,...await listReferralDrafts(auth.tenantId)});}
  catch(e){return failure(e);}
}
export async function POST(req:NextRequest){
  const auth=await requireAdmin();
  if(!isAuthResult(auth))return auth;
  if(!draftManagementEnabled())return json({ok:false,code:'DRAFTS_DISABLED'},503);
  // JSON-only same-origin requests. Tenant and actor always derive from session.
  if(req.headers.get('sec-fetch-site')==='cross-site'||req.headers.get('origin')!==req.nextUrl.origin||
    !/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')??''))return json({ok:false,code:'INVALID_ORIGIN_OR_CONTENT'},403);
  try{
    const reader=req.body?.getReader();
    if(!reader)throw new DraftError('INVALID_DRAFT',400);
    const chunks:Uint8Array[]=[];let bytes=0;
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>MAX_DRAFT_BYTES){await reader.cancel();throw new DraftError('DRAFT_TOO_LARGE',413);}
      chunks.push(value);
    }
    let raw:unknown;
    try{raw=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
    catch{throw new DraftError('INVALID_DRAFT',400);}
    return json({ok:true,draft:await saveReferralDraft(auth.tenantId,auth.userId,parseDraftSave(raw))},201);
  }catch(e){return failure(e);}
}
