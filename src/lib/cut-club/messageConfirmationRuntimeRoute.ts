import {NextRequest,NextResponse} from 'next/server';
import {ClubAuthError,secureBffKey} from './memberOtp';
import {isCutClubDualRuntimeReleased} from './messageConfirmationRuntimeGate';
import {startCanonicalMessageConfirmation,pollCanonicalMessageConfirmation,cancelCanonicalMessageConfirmation} from './messageConfirmationCanonicalRuntime';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers});
type Action='start'|'poll'|'cancel';
function exactBody(value:unknown,keys:string[]):value is Record<string,unknown>{
 return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&
   keys.every(k=>Object.prototype.hasOwnProperty.call(value,k));
}
export async function canonicalMessageRoute(req:NextRequest,action:Action){
 if(!secureBffKey(req.headers.get('authorization')))return reply({ok:false,code:'UNAUTHORIZED'},401);
 // Refuse before body parsing, tenant lookup, provider or database even when
 // someone has set a legacy environment flag. No real traffic while OFF.
 if(!isCutClubDualRuntimeReleased())return reply({ok:false,code:'MESSAGE_CONFIRMATION_UNAVAILABLE'},503);
 try{
  const claimed=Number(req.headers.get('content-length')??0);
  if(!Number.isFinite(claimed)||claimed<0||claimed>4096)return reply({ok:false,code:'INVALID_REQUEST'},400);
  const text=await req.text();
  if(Buffer.byteLength(text,'utf8')>4096)return reply({ok:false,code:'INVALID_REQUEST'},400);
  let value:unknown;try{value=JSON.parse(text);}catch{return reply({ok:false,code:'INVALID_REQUEST'},400);}
  if(action==='start'){
   if(!exactBody(value,['phone','purpose']))return reply({ok:false,code:'INVALID_REQUEST'},400);
   return reply({ok:true,...await startCanonicalMessageConfirmation(value.phone,value.purpose)});
  }
  if(!exactBody(value,['pendingToken']))return reply({ok:false,code:'INVALID_REQUEST'},400);
  if(action==='poll')return reply({ok:true,...await pollCanonicalMessageConfirmation(value.pendingToken)});
  await cancelCanonicalMessageConfirmation(value.pendingToken);
  return reply({ok:true});
 }catch(err){
  if(err instanceof ClubAuthError)return reply({ok:false,code:err.code},err.status);
  return reply({ok:false,code:'MESSAGE_CONFIRMATION_UNAVAILABLE'},503);
 }
}
