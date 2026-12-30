import 'server-only';
import { randomUUID } from 'node:crypto';
import type {Transaction} from 'mssql';
import {getPool,sql} from '@/lib/db';
import {getDrvowaIntegrationConfig} from '@/lib/integrations/drvowaConfig';
import {bindVerifiedPhoneInTransaction,ClubAuthError,cutClubOtpDisabled,cutClubTenant,digestToken,newOpaque,normalizeCutClubPhone,validPurpose,CLUB_SESSION_SECONDS,type VerifiedMemberIdentity} from './memberOtp';
import {isCutClubDualRuntimeReleased} from './messageConfirmationRuntimeGate';
import {createCanonicalMessageWriter,isCanonicalMessageProofSchemaReady} from './messageConfirmationDraftWriter';
import type {PairedProviderScope,ProviderStarted,ProviderReceipt,ExpectedMessageStart} from './messageConfirmationDraftPolicy';

type PairRow={ProviderBusinessID:string;ProviderIntegrationID:string;ProviderChannelID:string;ProviderAccountKey:string;DestinationPhone:string;ProviderOrigin:string;MappingEvidenceID:string;VerifiedAtUtc:Date};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE=/^[1-9][0-9]{7,14}$/;
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const unavailable=()=>new ClubAuthError('MESSAGE_CONFIRMATION_UNAVAILABLE',503);
function requireRelease(){
 if(!isCutClubDualRuntimeReleased()||cutClubOtpDisabled())throw unavailable();
}
type PinnedPair={tenantId:string;scope:PairedProviderScope;origin:string;apiKey:string;mappingEvidenceId:string};

/** Strict tenant-scoped approved pin; no environment phone, no fallback
 * integration key, no browser-provided receiver, no guessed masked number. */
async function loadPinnedPair():Promise<PinnedPair>{
 requireRelease(); // before any DB/config access
 const tenantId=cutClubTenant(),pool=await getPool();
 if(!await isCanonicalMessageProofSchemaReady(pool))throw unavailable();
 const rows=await pool.request().input('tenant',sql.UniqueIdentifier,tenantId)
  .input('code',sql.NVarChar(64),process.env.CUT_CLUB_AUTH_TENANT_CODE).query<PairRow>(`
   SELECT p.ProviderBusinessID,p.ProviderIntegrationID,p.ProviderChannelID,p.ProviderAccountKey,p.DestinationPhone,
     p.ProviderOrigin,p.MappingEvidenceID,p.VerifiedAtUtc
   FROM dbo.CutClubMessageReceiverPair p JOIN dbo.Tenant t ON t.TenantId=p.TenantId
   WHERE p.TenantId=@tenant AND t.Code=@code AND t.Status=N'active' AND p.State='VERIFIED'
     AND p.VerifiedAtUtc<=SYSUTCDATETIME() AND p.RevokedAtUtc IS NULL`);
 if(rows.recordset.length!==1)throw unavailable();
 const row=rows.recordset[0];
 if(![row.ProviderBusinessID,row.ProviderIntegrationID,row.ProviderChannelID,row.MappingEvidenceID].every(v=>typeof v==='string'&&UUID.test(v))
   ||!row.ProviderAccountKey||row.ProviderAccountKey.length>256||!PHONE.test(row.DestinationPhone)||!row.VerifiedAtUtc)throw unavailable();
 const configured=await getDrvowaIntegrationConfig();
 if(!configured||configured.status!=='ACTIVE'||typeof configured.drvowaIntegrationId!=='string'||
   configured.drvowaIntegrationId.toLowerCase()!==row.ProviderIntegrationID.toLowerCase()||!configured.inboundApiKey)throw unavailable();
 let url:URL;try{url=new URL(configured.drvowaBaseUrl);}catch{throw unavailable();}
 if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash||url.origin!==row.ProviderOrigin)throw unavailable();
 return {tenantId,origin:url.origin,apiKey:configured.inboundApiKey,mappingEvidenceId:row.MappingEvidenceID.toLowerCase(),scope:{
   businessId:row.ProviderBusinessID.toLowerCase(),integrationId:row.ProviderIntegrationID.toLowerCase(),
   channelId:row.ProviderChannelID.toLowerCase(),accountKey:row.ProviderAccountKey,destinationPhone:row.DestinationPhone}};
}
// Only the trusted server-to-server encrypted pairing credential is used.
// Redirect disabled to prevent credentials being sent to another origin.
async function providerRequest(pair:PinnedPair,endpoint:'start'|'consume'|'capability',body:unknown):Promise<unknown>{
 requireRelease();
 const response=await fetch(pair.origin+'/api/external/v2/otp/message-confirmation/'+endpoint,{
  method:'POST',headers:{Authorization:'Bearer '+pair.apiKey,Accept:'application/json','Content-Type':'application/json'},
  body:JSON.stringify(body),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000),
 });
 const payload=await response.json().catch(()=>null) as {code?:unknown}|null;
 if(!response.ok){
  if(response.status===410)throw new ClubAuthError('MESSAGE_CONFIRMATION_EXPIRED_OR_USED',410);
  if(response.status===429)throw new ClubAuthError('RATE_LIMITED',429);
  throw unavailable();
 }
 return payload;
}
/** Recheck the independently approved local mapping under the very same
 * transaction that consumes the challenge and issues a session. A revocation
 * or repin while the provider response was in flight cannot mint a session. */
async function assertPairStillVerified(tx:Transaction,pair:PinnedPair){
 const s=pair.scope;
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,pair.tenantId)
  .input('business',sql.UniqueIdentifier,s.businessId).input('integration',sql.UniqueIdentifier,s.integrationId)
  .input('channel',sql.UniqueIdentifier,s.channelId).input('accountKey',sql.NVarChar(256),s.accountKey)
  .input('destination',sql.NVarChar(20),s.destinationPhone).input('origin',sql.NVarChar(512),pair.origin)
  .input('evidence',sql.UniqueIdentifier,pair.mappingEvidenceId).query<{TenantId:string}>(`
   SELECT TenantId FROM dbo.CutClubMessageReceiverPair WITH(UPDLOCK,HOLDLOCK)
   WHERE TenantId=@tenant AND ProviderBusinessID=@business AND ProviderIntegrationID=@integration AND ProviderChannelID=@channel
    AND ProviderAccountKey=@accountKey AND DestinationPhone=@destination AND ProviderOrigin=@origin AND MappingEvidenceID=@evidence
    AND State='VERIFIED' AND RevokedAtUtc IS NULL AND VerifiedAtUtc<=SYSUTCDATETIME()`);
 if(r.recordset.length!==1)throw unavailable();
}
function hasExactKeys(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const actual=Object.keys(value);return actual.length===keys.length&&keys.every(key=>Object.prototype.hasOwnProperty.call(value,key));
}
const scopeKeys=['businessId','integrationId','channelId','accountKey','destinationPhone'] as const;
const startKeys=['tenantId','requestId','challengeId','phone','purpose','scope','createdAtMs','expiresAtMs','message'] as const;
const receiptKeys=['tenantId','requestId','challengeId','phone','purpose','scope','status','verified','inboundAtMs','consumedAtMs'] as const;
function isProviderStarted(value:unknown):value is ProviderStarted{
 return hasExactKeys(value,startKeys)&&hasExactKeys(value.scope,scopeKeys)&&
  typeof value.tenantId==='string'&&typeof value.requestId==='string'&&typeof value.challengeId==='string'&&
  typeof value.phone==='string'&&(value.purpose==='LOGIN'||value.purpose==='CUT_CLUB_SIGNUP')&&
  typeof value.createdAtMs==='number'&&typeof value.expiresAtMs==='number'&&typeof value.message==='string';
}
function isProviderReceipt(value:unknown):value is ProviderReceipt{
 return hasExactKeys(value,receiptKeys)&&hasExactKeys(value.scope,scopeKeys)&&
  typeof value.tenantId==='string'&&typeof value.requestId==='string'&&typeof value.challengeId==='string'&&
  typeof value.phone==='string'&&(value.purpose==='LOGIN'||value.purpose==='CUT_CLUB_SIGNUP')&&
  value.status==='CONSUMED'&&value.verified===true&&typeof value.inboundAtMs==='number'&&typeof value.consumedAtMs==='number';
}
function isPendingReceipt(value:unknown){
 return hasExactKeys(value,['status','verified'])&&value.status==='PENDING'&&value.verified===false;
}
function requirePendingToken(token:unknown):string{
 if(typeof token!=='string'||!TOKEN.test(token))throw new ClubAuthError('MESSAGE_CONFIRMATION_EXPIRED_OR_USED',410);
 return token;
}
export async function readCutClubDualMode(){
 // Existing OTP pause behavior remains identical while release is OFF.
 const paused=cutClubOtpDisabled();
 if(!isCutClubDualRuntimeReleased())return {otpRequired:!paused,messageConfirmationAvailable:false};
 if(paused)return {otpRequired:true,messageConfirmationAvailable:false};
 try{
  const pair=await loadPinnedPair();
  const readiness=await providerRequest(pair,'capability',{tenantId:pair.tenantId});
  if(!hasExactKeys(readiness,['available','tenantId','scope'])||readiness.available!==true||readiness.tenantId!==pair.tenantId||
    !hasExactKeys(readiness.scope,scopeKeys))return {otpRequired:true,messageConfirmationAvailable:false};
  const verifiedScope=readiness.scope;
  if(!scopeKeys.every(key=>verifiedScope[key]===pair.scope[key]))
    return {otpRequired:true,messageConfirmationAvailable:false};
  return {otpRequired:true,messageConfirmationAvailable:true,messageConfirmationDestination:pair.scope.destinationPhone};
 }catch{return {otpRequired:true,messageConfirmationAvailable:false};}
}
export async function startCanonicalMessageConfirmation(raw:unknown,purpose:unknown){
 requireRelease();
 const phone=normalizeCutClubPhone(raw);
 if(!phone||!validPurpose(purpose))throw new ClubAuthError('INVALID_REQUEST',400);
 const pair=await loadPinnedPair(),pendingToken=newOpaque();
 const expected:ExpectedMessageStart={tenantId:pair.tenantId,requestId:randomUUID(),phone,purpose,
   browserTokenDigest:digestToken(pendingToken),scope:pair.scope};
 const received=await providerRequest(pair,'start',{tenantId:pair.tenantId,requestId:expected.requestId,phone,purpose});
 if(!isProviderStarted(received))throw unavailable();
 const writer=createCanonicalMessageWriter(await getPool());
 // Actual pending row persists only after validating the provider-authenticated
 // response against the separately approved receiver pin and browser digest.
 await writer.prepare(received,expected);
 return {pendingToken,destinationPhone:received.scope.destinationPhone,message:received.message,
  expiresAtUtc:new Date(received.expiresAtMs).toISOString()};
}
export async function pollCanonicalMessageConfirmation(raw:unknown){
 requireRelease();
 const token=requirePendingToken(raw),pair=await loadPinnedPair(),lease=randomUUID(),digest=digestToken(token);
 const writer=createCanonicalMessageWriter(await getPool());
 const pending=await writer.claim(pair.tenantId,digest,lease);
 if(!pending)throw new ClubAuthError('MESSAGE_CONFIRMATION_EXPIRED_OR_USED',410);
 // Do not contact the provider if the approved channel changed after start.
 const scope=pair.scope,p=pending.scope;
 if(scope.businessId!==p.businessId||scope.integrationId!==p.integrationId||scope.channelId!==p.channelId||
    scope.accountKey!==p.accountKey||scope.destinationPhone!==p.destinationPhone){
  await writer.cancel(pair.tenantId,digest);throw unavailable();
 }
 let received:unknown;
 try{received=await providerRequest(pair,'consume',{tenantId:pair.tenantId,requestId:pending.requestId,
   challengeId:pending.challengeId,phone:pending.phone,purpose:pending.purpose});}
 catch(error){
  if(error instanceof ClubAuthError&&error.status===410){await writer.cancel(pair.tenantId,digest);throw error;}
  await writer.releasePending(pair.tenantId,digest,lease);
  throw error;
 }
 if(isPendingReceipt(received)){
  if(!await writer.releasePending(pair.tenantId,digest,lease))throw new ClubAuthError('MESSAGE_CONFIRMATION_EXPIRED_OR_USED',410);
  return {status:'PENDING' as const};
 }
 if(!isProviderReceipt(received))throw unavailable();
 const result:{identity?:VerifiedMemberIdentity}={};
 const sessionToken=await writer.consume(pair.tenantId,digest,lease,received,scope,async(tx,tenant,phone)=>{
  await assertPairStillVerified(tx,pair);
  const identity=await bindVerifiedPhoneInTransaction(tx,tenant,phone);result.identity=identity;return identity.accountId;
 });
 if(!result.identity)throw unavailable();
 return {status:'VERIFIED' as const,sessionToken,linkStatus:result.identity.linkStatus,expiresInSec:CLUB_SESSION_SECONDS};
}
export async function cancelCanonicalMessageConfirmation(raw:unknown){
 requireRelease();
 const token=requirePendingToken(raw),tenantId=cutClubTenant();
 const writer=createCanonicalMessageWriter(await getPool());
 await writer.cancel(tenantId,digestToken(token));
}
