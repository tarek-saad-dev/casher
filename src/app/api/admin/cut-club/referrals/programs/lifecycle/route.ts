import {NextRequest,NextResponse} from 'next/server';
import {requireAdmin,isAuthResult} from '@/lib/api-auth';
import {DraftError} from '@/lib/referrals/programDraftContract';
import {parseLifecycleCommand,parseProgramId} from '@/lib/referrals/programLifecycle';
import {changeProgramLifecycle,lifecycleManagementEnabled,readProgramLifecycle} from '@/lib/referrals/programLifecycleRepository';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const failure=(e:unknown)=>e instanceof DraftError?json({ok:false,code:e.code},e.status):json({ok:false,code:'LIFECYCLE_UNAVAILABLE'},503);
export async function GET(req:NextRequest){
 const auth=await requireAdmin();if(!isAuthResult(auth))return auth;
 if(!lifecycleManagementEnabled())return json({ok:false,code:'LIFECYCLE_DISABLED'},503);
 try{return json({ok:true,...await readProgramLifecycle(auth.tenantId,parseProgramId(req.nextUrl.searchParams.get('programId')))});}
 catch(e){return failure(e);}
}
export async function POST(req:NextRequest){
 const auth=await requireAdmin();if(!isAuthResult(auth))return auth;
 if(!lifecycleManagementEnabled())return json({ok:false,code:'LIFECYCLE_DISABLED'},503);
 if(req.headers.get('sec-fetch-site')==='cross-site'||req.headers.get('origin')!==req.nextUrl.origin||
   !/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')??''))return json({ok:false,code:'INVALID_ORIGIN_OR_CONTENT'},403);
 try{
  const reader=req.body?.getReader();if(!reader)throw new DraftError('INVALID_LIFECYCLE',400);
  const chunks:Uint8Array[]=[];let bytes=0;
  while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;
   if(bytes>2048){await reader.cancel();throw new DraftError('LIFECYCLE_TOO_LARGE',413);}chunks.push(value);}
  let raw:unknown;try{raw=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new DraftError('INVALID_LIFECYCLE',400);}
  return json({ok:true,...await changeProgramLifecycle(auth.tenantId,auth.userId,parseLifecycleCommand(raw))},201);
 }catch(e){return failure(e);}
}
