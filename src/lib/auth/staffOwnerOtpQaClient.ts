/**
 * Isolated HTTP contract client, never a production provider configuration.
 * Only the disposable GitHub Actions SQL fixture may instantiate this client.
 * Dedicated owner purpose; no SIGNUP fallback, redirects or automatic retries.
 */
import { OWNER_CONTACT_PURPOSE, normalizeOwnerRecoveryPhone, validateOwnerContactSend, validateOwnerContactVerification } from './staffOwnerContact';

import { OWNER_RESET_PURPOSE, validResetSend, validResetVerification } from './staffOwnerPasswordReset';

export class OwnerOtpQaError extends Error {
  constructor(readonly code:'unavailable'|'invalid'|'rate_limited') { super('OWNER_OTP_'+code.toUpperCase()); }
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=()=>new OwnerOtpQaError('unavailable');
type QaConfig={baseUrl:string;apiKey:string};
export function createOwnerOtpQaClient(config:QaConfig) { return createScopedQaClient(config,OWNER_CONTACT_PURPOSE); }
/** A separate key must be configured by the test harness; no enrollment fallback. */
export function createOwnerRecoveryOtpQaClient(config:QaConfig) { return createScopedQaClient(config,OWNER_RESET_PURPOSE); }
function createScopedQaClient(config:QaConfig,purpose:typeof OWNER_CONTACT_PURPOSE|typeof OWNER_RESET_PURPOSE) {
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.CI!=='true'||process.env.STAFF_EPOCH_DISPOSABLE_SQL!=='1')throw fail();
  let url:URL;
  try{url=new URL(config.baseUrl);}catch{throw fail();}
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.pathname!=='/'||url.search||url.hash||
    !/^[a-f0-9]{64}$/.test(config.apiKey))throw fail();
  async function call(action:'send'|'verify',body:object):Promise<Record<string,unknown>> {
    let response:Response;
    try{
      response=await fetch(url.origin+'/api/external/v1/otp/'+action,{method:'POST',
        headers:{authorization:'Bearer '+config.apiKey,'content-type':'application/json'},
        body:JSON.stringify(body),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000)});
    }catch{throw fail();}
    if(response.status!==200){
      await response.body?.cancel().catch(()=>{});
      if(response.status===429)throw new OwnerOtpQaError('rate_limited');
      if(action==='verify'&&[400,409,410].includes(response.status))throw new OwnerOtpQaError('invalid');
      throw fail();
    }
    if(!response.headers.get('content-type')?.toLowerCase().includes('application/json'))throw fail();
    const data:unknown=await response.json().catch(()=>null);
    if(!data||typeof data!=='object'||Array.isArray(data))throw fail();
    return data as Record<string,unknown>;
  }
  return {
    async send(rawPhone:string,requestId:string){
      const phone=normalizeOwnerRecoveryPhone(rawPhone);
      if(!uuid.test(requestId))throw new OwnerOtpQaError('invalid');
      const data=await call('send',{phone,purpose,requestId});
      const ack={purpose:String(data.purpose??''),status:String(data.status??''),phoneNormalized:String(data.phoneNormalized??''),
        challengeId:String(data.challengeId??''),expiresAtMs:typeof data.expiresAtUtc==='string'?Date.parse(data.expiresAtUtc):NaN};
      if(!(purpose===OWNER_RESET_PURPOSE?validResetSend(phone,ack):validateOwnerContactSend(phone,ack)))throw fail();
      return ack;
    },
    async verify(rawPhone:string,challengeId:string,code:string){
      const phone=normalizeOwnerRecoveryPhone(rawPhone);
      if(!uuid.test(challengeId)||typeof code!=='string'||!/^\d{6}$/.test(code))throw new OwnerOtpQaError('invalid');
      const data=await call('verify',{phone,purpose,challengeId,code});
      const ack={purpose:String(data.purpose??''),verified:data.verified===true,phoneNormalized:String(data.phoneNormalized??''),challengeId:String(data.challengeId??'')};
      if(!(purpose===OWNER_RESET_PURPOSE?validResetVerification(phone,challengeId,ack):validateOwnerContactVerification(phone,challengeId,ack)))throw fail();
      return ack;
    }
  };
}
