/**
 * OFF-only design contract; intentionally not imported by any active route.
 * The trusted adapter must authenticate the paired provider response before
 * passing it here. Matching fields never substitute for signed transport.
 * Database transitions must separately enforce a scoped UPDATE lease/CAS.
 */
export type AuthProof={
  method:'OTP'|'WHATSAPP_MESSAGE'|null;
  verifiedAtMs:number|null;otpVerifiedAtMs:number|null;
};
export type PairedProviderScope={
  businessId:string;integrationId:string;channelId:string;accountKey:string;destinationPhone:string;
};
export type MessagePending={
  tenantId:string;requestId:string;challengeId:string;phone:string;purpose:'LOGIN'|'CUT_CLUB_SIGNUP';
  browserTokenDigest:string;scope:PairedProviderScope;createdAtMs:number;expiresAtMs:number;
  status:'READY'|'VERIFYING'|'CONSUMED'|'CANCELLED';lease:string|null;
};
export type ProviderReceipt={
  tenantId:string;requestId:string;challengeId:string;phone:string;purpose:'LOGIN'|'CUT_CLUB_SIGNUP';
  scope:PairedProviderScope;status:'PENDING'|'CONSUMED';verified:boolean;inboundAtMs:number;consumedAtMs:number;
};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST=/^[0-9a-f]{64}$/;
const PHONE=/^[1-9][0-9]{7,14}$/;
const MAX_MESSAGE_LIFETIME_MS=120_000;

export function canOfferMessageConfirmation(_enableFlag:boolean,_otpPaused:boolean):boolean {
  // Deliberate hard OFF until the paired staging acceptance and separate
  // security review. No environment option alone can make this reachable.
  return false;
}

/** Creation/renewal timestamps and historic pause never prove OTP. */
export function hasFreshVerifiedOtp(proof:AuthProof|null,nowMs:number,maxAgeMs:number):boolean {
  if(proof?.method!=='OTP'||proof.verifiedAtMs===null||proof.otpVerifiedAtMs===null||
      !Number.isSafeInteger(nowMs)||!Number.isSafeInteger(maxAgeMs)||maxAgeMs<0||
      !Number.isSafeInteger(proof.verifiedAtMs)||!Number.isSafeInteger(proof.otpVerifiedAtMs)||
      proof.verifiedAtMs!==proof.otpVerifiedAtMs)return false;
  const age=nowMs-proof.otpVerifiedAtMs;
  return Number.isSafeInteger(age)&&age>=0&&age<=maxAgeMs;
}
function validScope(scope:PairedProviderScope):boolean {
  return !!scope&&typeof scope.businessId==='string'&&typeof scope.integrationId==='string'&&
    typeof scope.channelId==='string'&&UUID.test(scope.businessId)&&UUID.test(scope.integrationId)&&UUID.test(scope.channelId)&&
    typeof scope.accountKey==='string'&&scope.accountKey.length>0&&scope.accountKey.length<=256&&
    typeof scope.destinationPhone==='string'&&PHONE.test(scope.destinationPhone);
}
function sameScope(a:PairedProviderScope,b:PairedProviderScope):boolean {
  return validScope(a)&&validScope(b)&&a.businessId===b.businessId&&a.integrationId===b.integrationId&&
    a.channelId===b.channelId&&a.accountKey===b.accountKey&&a.destinationPhone===b.destinationPhone;
}
function validPending(p:MessagePending,tenantId:string,browserDigest:string,nowMs:number):boolean {
  return UUID.test(tenantId)&&UUID.test(p.requestId)&&UUID.test(p.challengeId)&&p.tenantId===tenantId&&
    DIGEST.test(browserDigest)&&p.browserTokenDigest===browserDigest&&PHONE.test(p.phone)&&
    (p.purpose==='LOGIN'||p.purpose==='CUT_CLUB_SIGNUP')&&validScope(p.scope)&&
    Number.isSafeInteger(nowMs)&&Number.isSafeInteger(p.createdAtMs)&&Number.isSafeInteger(p.expiresAtMs)&&
    p.createdAtMs<=nowMs&&nowMs<p.expiresAtMs&&p.expiresAtMs>p.createdAtMs&&
    p.expiresAtMs-p.createdAtMs<=MAX_MESSAGE_LIFETIME_MS;
}
export function mayClaimMessage(p:MessagePending,tenantId:string,browserDigest:string,nowMs:number):boolean {
  return p.status==='READY'&&p.lease===null&&validPending(p,tenantId,browserDigest,nowMs);
}
export function canConsumeMessage(p:MessagePending,r:ProviderReceipt,trustedScope:PairedProviderScope,
  tenantId:string,browserDigest:string,lease:string,nowMs:number):boolean {
  return !!r&&p.status==='VERIFYING'&&UUID.test(lease)&&p.lease===lease&&validPending(p,tenantId,browserDigest,nowMs)&&
    sameScope(p.scope,trustedScope)&&sameScope(p.scope,r.scope)&&r.tenantId===tenantId&&r.requestId===p.requestId&&
    r.challengeId===p.challengeId&&r.phone===p.phone&&r.purpose===p.purpose&&r.status==='CONSUMED'&&r.verified===true&&
    Number.isSafeInteger(r.inboundAtMs)&&Number.isSafeInteger(r.consumedAtMs)&&
    r.inboundAtMs>=p.createdAtMs&&r.consumedAtMs>=r.inboundAtMs&&r.consumedAtMs<=nowMs&&r.consumedAtMs<p.expiresAtMs;
}
