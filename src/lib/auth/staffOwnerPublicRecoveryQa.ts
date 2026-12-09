/** Public-shaped rehearsal only. Hard disabled outside hosted test runtime.
 * Generic start response is shape-equivalent, not a proof of timing privacy. */
import {createHmac} from 'node:crypto';
import type {ConnectionPool} from 'mssql';
import {ownerResetQaEnabled,lookupResetOwner,ownerResetAlreadyPending,readPendingOwnerReset,recordOwnerResetChallenge,completeOwnerPasswordReset,validNewOwnerPassword} from './staffOwnerPasswordReset';
import {admitOwnerReset} from './staffOwnerResetAdmission';
import {normalizeOwnerRecoveryPhone} from './staffOwnerContact';
import {createOwnerRecoveryOtpQaClient} from './staffOwnerOtpQaClient';
import {assertStaffEpochStagingDatabase} from './staffEpochStaging';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const requestUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
/** Same client attempt + normalized input yields the same opaque ID for
 * eligible and ineligible accounts. Domain-separated HMAC, no DB lookup. */
export function deriveRecoveryAttemptId(secret:string,requestId:string,login:string,phone:string):string {
  if(!/^[a-f0-9]{64}$/.test(secret)||!requestUuid.test(requestId))throw new Error('RECOVERY_ATTEMPT_INVALID');
  const bytes=createHmac('sha256',secret).update(JSON.stringify(['owner-recovery-attempt-v1',requestId.toLowerCase(),login.trim(),phone])).digest().subarray(0,16);
  bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const h=bytes.toString('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
const result=(status:number,body:object)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const invalid=()=>result(400,{error:'INVALID_OR_EXPIRED_RECOVERY'});
async function parse(req:Request):Promise<Record<string,unknown>|null>{
  if(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return null;
  const reader=req.body?.getReader();if(!reader)return null;
  let size=0;const chunks:Uint8Array[]=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>4096){await reader.cancel();return null;}chunks.push(value);}
    const value:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
  }catch{return null;}finally{reader.releaseLock();}
}
type Deps={pool:()=>Promise<ConnectionPool>;otp:()=>ReturnType<typeof createOwnerRecoveryOtpQaClient>};
const active=new Set<string>();
export function createPublicRecoveryQaHandler(action:'start'|'complete',deps:Deps){
  return async(req:Request):Promise<Response>=>{
    if(!ownerResetQaEnabled()||process.env.OWNER_PUBLIC_RECOVERY_API_QA!=='1')return result(404,{error:'NOT_FOUND'});
    const url=new URL(req.url);
    if(req.method!=='POST'||url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||req.headers.get('origin')!==url.origin||
      (req.headers.get('sec-fetch-site')!==null&&req.headers.get('sec-fetch-site')!=='same-origin'))return result(403,{error:'DENIED'});
    const data=await parse(req);if(!data)return invalid();
    if(action==='start'){
      if(Object.keys(data).sort().join(',')!=='login,phone,requestId'||typeof data.login!=='string'||!data.login.trim()||data.login.length>128||typeof data.requestId!=='string'||!requestUuid.test(data.requestId))return invalid();
      let phone:string;try{phone=normalizeOwnerRecoveryPhone(data.phone);}catch{return invalid();}
      const secret=process.env.OWNER_RESET_QA_ADMISSION_SECRET;
      if(!secret||!/^[a-f0-9]{64}$/.test(secret))return result(503,{error:'TEMPORARILY_UNAVAILABLE'});
      const resetId=deriveRecoveryAttemptId(secret,data.requestId,data.login,phone);
      // Always return the same locally derived ID, regardless of eligibility.
      // The browser can retry an interrupted request with its original nonce.
      // This equalizes the response shape/identity, NOT execution timing.
      try{
        if(active.size>=16||active.has(phone))return result(202,{accepted:true,resetId});
        active.add(phone);
        try{
          const pool=await deps.pool();await assertStaffEpochStagingDatabase(pool);
          if(await admitOwnerReset(pool,'start',phone)){
            const owner=await lookupResetOwner(pool,data.login,phone);
            if(owner&&!(await ownerResetAlreadyPending(pool,owner))){
              const ack=await deps.otp().send(phone,resetId);
              await recordOwnerResetChallenge(pool,owner,ack,resetId);
            }
          }
        }finally{active.delete(phone);}
      }catch{/* generic start response, no logs of identity or secret */}
      return result(202,{accepted:true,resetId});
    }
    if(Object.keys(data).sort().join(',')!=='code,newPassword,resetId'||typeof data.resetId!=='string'||!uuid.test(data.resetId)||
      typeof data.code!=='string'||!/^\d{6}$/.test(data.code)||!validNewOwnerPassword(data.newPassword))return invalid();
    try{
      const pool=await deps.pool();await assertStaffEpochStagingDatabase(pool);
      const id=data.resetId.toLowerCase();
      if(!(await admitOwnerReset(pool,'complete',id)))return invalid();
      const pending=await readPendingOwnerReset(pool,id);if(!pending)return invalid();
      const ack=await deps.otp().verify(pending.owner.phone,pending.providerId,data.code);
      const reset=await completeOwnerPasswordReset(pool,pending.owner,id,pending.providerId,ack,data.newPassword);
      return reset.kind==='reset'?result(200,{ok:true}):invalid();
    }catch{return invalid();}
  };
}
export function publicRecoveryQaRoute(action:'start'|'complete'){
  return createPublicRecoveryQaHandler(action,{
    pool:async()=>{const {getPool}=await import('../db');return getPool();},
    otp:()=>createOwnerRecoveryOtpQaClient({baseUrl:process.env.OWNER_RECOVERY_QA_OTP_URL??'',apiKey:process.env.OWNER_RECOVERY_QA_OTP_KEY??''}),
  });
}
