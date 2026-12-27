import {NextRequest,NextResponse} from 'next/server';
import {secureBffKey,ClubAuthError} from '@/lib/cut-club/memberOtp';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
const reply=(value:unknown,status=200)=>NextResponse.json(value,{status,headers});
function fail(err:unknown){
  if(err instanceof ClubAuthError)return reply({ok:false,code:err.code},err.status);
  const code=err instanceof Error?err.message:'';
  if(code==='MESSAGE_CONFIRMATION_EXPIRED_OR_USED')return reply({ok:false,code},410);
  if(code==='RATE_LIMITED')return reply({ok:false,code},429);
  if(code==='INVALID_REQUEST'||code==='INVALID_PHONE')return reply({ok:false,code:'INVALID_REQUEST'},400);
  return reply({ok:false,code:'MESSAGE_CONFIRMATION_UNAVAILABLE'},503);
}
import {startCutClubMessageConfirmation} from '@/lib/cut-club/memberOtp';
export async function POST(req:NextRequest){
  if(!secureBffKey(req.headers.get('authorization')))return reply({ok:false,code:'UNAUTHORIZED'},401);
  try {
    const data=await req.json();
    if(!data||typeof data!=='object')return reply({ok:false,code:'INVALID_REQUEST'},400);
    return reply({ok:true,...await startCutClubMessageConfirmation(data.phone,data.purpose)});
  }catch(err){return fail(err);}
}
