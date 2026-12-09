/** Authenticated, hosted disposable QA only. Never enable in production. */
import { createHash, randomUUID } from 'node:crypto';
import sql, {type ConnectionPool,type Transaction} from 'mssql';
import { COOKIE_NAME,verifyStaffSessionToken } from '../session';
import { readStaffEpoch } from './staffEpochRepository';
import { assertStaffEpochStagingDatabase } from './staffEpochStaging';
import { reauthenticateRecordedOwner } from './staffOwnerReauthentication';
import { normalizeOwnerRecoveryPhone,readOwnerEnrollmentState,recordOwnerContactChallenge,confirmOwnerEnrollmentInTransaction } from './staffOwnerContact';
import { createOwnerOtpQaClient,OwnerOtpQaError } from './staffOwnerOtpQaClient';
import { createLoginAdmission } from './loginAdmission';

export function ownerEnrollmentQaEnabled(env:NodeJS.ProcessEnv=process.env) {
  return env.NODE_ENV==='test'&&env.GITHUB_ACTIONS==='true'&&env.CI==='true'&&
    env.STAFF_EPOCH_DISPOSABLE_SQL==='1'&&env.STAFF_EPOCH_STAGING_ONLY==='1'&&env.OWNER_ENROLLMENT_API_QA==='1';
}
type TenantAuthorization={ok:true;userId:number;tenantId:string;membershipId:string;activeBranchId:number;isSuperAdmin:boolean};
type AuthorizeTenant=(req:Request)=>Promise<TenantAuthorization|Response>;
type Dependencies={pool:()=>Promise<ConnectionPool>;otp:()=>ReturnType<typeof createOwnerOtpQaClient>;authorizeTenant:AuthorizeTenant};
const busy=new Set<number>();
const verifyAdmission=createLoginAdmission({windowMs:60000,pairLimit:10,ipLimit:10,maxBuckets:4096,maxConcurrent:8});
const response=(status:number,body:object)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const denied=()=>response(403,{error:'OWNER_ENROLLMENT_DENIED'});
function rawCookie(req:Request) {
  const matches=(req.headers.get('cookie')??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(COOKIE_NAME+'='));
  return matches.length===1?matches[0].slice(COOKIE_NAME.length+1):null;
}
async function body(req:Request):Promise<Record<string,unknown>|null> {
  if(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return null;
  const length=Number(req.headers.get('content-length')??0);
  if(!Number.isFinite(length)||length>8192)return null;
  const reader=req.body?.getReader();if(!reader)return null;
  let size=0;const chunks:Uint8Array[]=[];
  try{
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
      if(size>8192){await reader.cancel();return null;}chunks.push(value);}
    const parsed:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed as Record<string,unknown>:null;
  }catch{return null;}finally{reader.releaseLock();}
}
async function transaction<T>(pool:ConnectionPool,work:(tx:Transaction)=>Promise<T>):Promise<T>{
  const tx=new sql.Transaction(pool);await tx.begin();let committed=false;
  try{const result=await work(tx);await tx.commit();committed=true;return result;}
  finally{if(!committed)await tx.rollback().catch(()=>{});}
}
export function createOwnerEnrollmentHandler(action:'start'|'verify',deps:Dependencies){
  return async(req:Request):Promise<Response>=>{
    if(!ownerEnrollmentQaEnabled())return response(404,{error:'NOT_FOUND'});
    // Do not trust Host/forwarded headers. QA accepts explicit loopback origin
    // matching request URL; no cross-origin browser or missing-origin mutation.
    let url:URL;try{url=new URL(req.url);}catch{return denied();}
    if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||req.headers.get('origin')!==url.origin||
      (req.headers.get('sec-fetch-site')!==null&&req.headers.get('sec-fetch-site')!=='same-origin'))return denied();
    const token=rawCookie(req);
    if(!token)return response(401,{error:'SESSION_REQUIRED'});
    let locked:number|undefined;
    let release:(()=>void)|undefined;
    try{
      const pool=await deps.pool();await assertStaffEpochStagingDatabase(pool);
      const verified=await verifyStaffSessionToken(token,id=>readStaffEpoch(pool,id));
      if(!verified.ok)return response(401,{error:'SESSION_REQUIRED'});
      const p=verified.payload;
      if(!p.TenantId||!p.MembershipId||p.CredentialEpoch===undefined)return denied();
      const session={...p,TenantId:p.TenantId,MembershipId:p.MembershipId,CredentialEpoch:p.CredentialEpoch};
      // The Next route supplies the existing DRVO-013 authenticate() gate.
      // Run it only after the disposable DB preflight and signature check.
      // Independently compare the resolved tenant, membership and branch to
      // the exact bound token before any body handling or OTP/SQL mutation.
      const auth=await deps.authorizeTenant(req);
      if(auth instanceof Response)return response(auth.status===401?401:auth.status>=500?503:403,{error:auth.status===401?'SESSION_REQUIRED':auth.status>=500?'TEMPORARILY_UNAVAILABLE':'OWNER_ENROLLMENT_DENIED'});
      if(auth.ok!==true||auth.isSuperAdmin!==false||auth.userId!==p.UserID||auth.activeBranchId!==p.ActiveBranchID||
        auth.tenantId.toLowerCase()!==p.TenantId.toLowerCase()||auth.membershipId.toLowerCase()!==p.MembershipId.toLowerCase())return denied();
      const data=await body(req);if(!data)return response(400,{error:'INVALID_INPUT'});
      // Exact-session binding, no reusable browser ticket. Branch switch or new
      // login invalidates this continuation; restart after pending expiry.
      const binding=createHash('sha256').update(token).digest('hex');
      if(busy.size>=32||busy.has(p.UserID))return response(429,{error:'RETRY_LATER'});
      busy.add(p.UserID);locked=p.UserID;
      if(action==='start'){
        if(Object.keys(data).sort().join(',')!=='password,phone'||typeof data.password!=='string')return response(400,{error:'INVALID_INPUT'});
        let phone:string;try{phone=normalizeOwnerRecoveryPhone(data.phone);}catch{return response(400,{error:'INVALID_INPUT'});}
        const auth=await reauthenticateRecordedOwner(pool,session,data.password);
        if(auth.kind==='rate_limited')return response(429,{error:'RETRY_LATER'});
        if(auth.kind==='unavailable')return response(503,{error:'TEMPORARILY_UNAVAILABLE'});
        if(auth.kind!=='authenticated')return denied();
        const state=await readOwnerEnrollmentState(pool,session,binding);
        if(state.kind==='pending'&&state.pending.phone===phone)return response(200,{ok:true,expiresAtMs:state.pending.expiresAtMs});
        if(state.kind!=='available')return denied();
        // No retry on uncertain provider result. Provider limits remain in
        // effect; this bounded single-process guard is not a distributed lock.
        const ack=await deps.otp().send(phone,randomUUID());
        const result=await transaction(pool,tx=>recordOwnerContactChallenge(tx,auth.proof,phone,ack,binding));
        if(result.kind!=='recorded')return denied();
        return response(200,{ok:true,expiresAtMs:Math.min(ack.expiresAtMs,auth.proof.reauthenticatedAtMs+300000)});
      }
      if(Object.keys(data).join(',')!=='code'||typeof data.code!=='string'||!/^\d{6}$/.test(data.code))return response(400,{error:'INVALID_INPUT'});
      const permit=verifyAdmission.acquire('owner:'+p.UserID,'verify');
      if(!permit.allowed)return response(429,{error:'RETRY_LATER'});release=permit.release;
      const state=await readOwnerEnrollmentState(pool,session,binding);
      if(state.kind!=='pending')return denied();
      const pending=state.pending;
      const ack=await deps.otp().verify(pending.phone,pending.challengeId,data.code);
      const result=await transaction(pool,tx=>confirmOwnerEnrollmentInTransaction(tx,session,binding,pending.challengeId,ack));
      return result.kind==='verified'?response(200,{ok:true,verified:true}):denied();
    }catch(err){
      if(err instanceof OwnerOtpQaError){
        if(err.code==='rate_limited')return response(429,{error:'RETRY_LATER'});
        if(err.code==='invalid')return response(400,{error:'INVALID_OR_EXPIRED_CODE'});
      }
      return response(503,{error:'TEMPORARILY_UNAVAILABLE'});
    }finally{release?.();if(locked!==undefined)busy.delete(locked);}
  };
}
export function ownerEnrollmentRoute(action:'start'|'verify',authorizeTenant:AuthorizeTenant){
  return createOwnerEnrollmentHandler(action,{
    authorizeTenant,
    pool:async()=>{const {getPool}=await import('../db');return getPool();},
    otp:()=>createOwnerOtpQaClient({baseUrl:process.env.OWNER_ENROLLMENT_QA_OTP_URL??'',apiKey:process.env.OWNER_ENROLLMENT_QA_OTP_KEY??''}),
  });
}
