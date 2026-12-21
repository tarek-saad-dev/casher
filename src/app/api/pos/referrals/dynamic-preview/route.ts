import {NextRequest,NextResponse} from 'next/server';
import {requirePageAccess,isAuthResult} from '@/lib/api-auth';
import {DraftError} from '@/lib/referrals/programDraftContract';
import {ReferralCheckoutError} from '@/lib/referrals/referralCheckoutPolicy';
import {MAX_POS_REFERRAL_PREVIEW_BYTES,parseDynamicPosPreview} from '@/lib/referrals/dynamicPosPreviewContract';
import {dynamicPosPreviewEnabled,readDynamicPosPreview} from '@/lib/referrals/dynamicPosPreviewService';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store','X-Robots-Tag':'noindex'}});
export async function POST(req:NextRequest){
 const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
 if(!dynamicPosPreviewEnabled())return reply({ok:false,code:'DYNAMIC_PREVIEW_DISABLED'},503);
 const origin=process.env.REFERRAL_POS_PREVIEW_ORIGIN||(process.env.NODE_ENV==='production'?null:req.nextUrl.origin);
 if(!origin||req.headers.get('origin')!==origin||req.headers.get('sec-fetch-site')==='cross-site'||
  !/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')??''))return reply({ok:false,code:'INVALID_ORIGIN_OR_CONTENT'},403);
 try{
  const reader=req.body?.getReader();if(!reader)throw new DraftError('INVALID_DYNAMIC_PREVIEW',400);
  const chunks:Uint8Array[]=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
   if(size>MAX_POS_REFERRAL_PREVIEW_BYTES){await reader.cancel();throw new DraftError('PREVIEW_TOO_LARGE',413);}chunks.push(value);}
  let body:unknown;
  try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new DraftError('INVALID_DYNAMIC_PREVIEW',400);}
  const cart=parseDynamicPosPreview(body);
  return reply({ok:true,...await readDynamicPosPreview({...cart,tenantId:auth.tenantId,branchId:auth.activeBranchId})});
 }catch(e){
  if(e instanceof DraftError||e instanceof ReferralCheckoutError)return reply({ok:false,code:e.code},e.status);
  return reply({ok:false,code:'DYNAMIC_PREVIEW_UNAVAILABLE'},503);
 }
}
