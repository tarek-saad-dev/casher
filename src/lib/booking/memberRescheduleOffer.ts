/**
 * Server-authenticated short-lived preview offer. Not authorization or a slot hold.
 * Member identity is attested by an opaque tag; no internal member IDs or phone
 * are serialized. Canonical transaction guard must still revalidate all claims.
 */
import 'server-only';
import { createHash,createHmac,timingSafeEqual } from 'node:crypto';
import { isBusinessDateString,isHhmm } from '@/lib/booking/domain/BusinessDate';
import type { MemberCancellationBinding } from './memberBookingCancellationGuard';
import type { MemberMoveEvidence } from './memberRescheduleGuard';
type Offer=MemberMoveEvidence['approvedOffer'];
type Target=Omit<Offer,'tenantId'|'accountId'|'clientId'|'expiresAtMs'>;
type Binding=Pick<MemberCancellationBinding,'tenantId'|'accountId'|'clientId'>;
const ttlMs=120000;
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
type OfferEnvironment={SESSION_SECRET?:string};
function key(env:OfferEnvironment) { const k=env.SESSION_SECRET?.trim();if(!k||k.length<32)throw Error('OFFER_CONFIG_REQUIRED');return k; }
const mac=(k:string,domain:string,value:string)=>createHmac('sha256',k).update(domain+'\0'+value).digest('base64url');
function same(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
function ownerTag(k:string,b:Binding){return mac(k,'member-reschedule-owner-v1',JSON.stringify([b.tenantId.toLowerCase(),b.accountId.toLowerCase(),b.clientId]));}
function validTarget(v:Target){return typeof v.bookingCode==='string'&&/^BK-[A-Z0-9]{4,24}$/.test(v.bookingCode)&&
  typeof v.branchCode==='string'&&v.branchCode.length>0&&v.branchCode.length<=32&&positive(v.barberId)&&
  digest(v.sourceRevision)&&digest(v.serviceTermsFingerprint)&&isBusinessDateString(v.workDate)&&isHhmm(v.time)&&
  (v.dayOffset===0||v.dayOffset===1)&&positive(v.startMs)&&positive(v.endMs)&&v.endMs>v.startMs&&v.endMs<=8640000000000000;
}
export function mintMemberRescheduleOffer(binding:Binding,target:Target,env:OfferEnvironment={SESSION_SECRET:process.env.SESSION_SECRET},nowMs=Date.now()){
  if(!validTarget(target)||!positive(nowMs))throw Error('OFFER_INVALID');
  const k=key(env);
  const body={v:1,owner:ownerTag(k,binding),bookingCode:target.bookingCode,sourceRevision:target.sourceRevision,
    branchCode:target.branchCode,barberId:target.barberId,workDate:target.workDate,time:target.time,dayOffset:target.dayOffset,
    startMs:target.startMs,endMs:target.endMs,serviceTermsFingerprint:target.serviceTermsFingerprint,expiresAtMs:nowMs+ttlMs};
  const encoded=Buffer.from(JSON.stringify(body)).toString('base64url');
  return {token:encoded+'.'+mac(k,'member-reschedule-offer-v1',encoded),expiresAtMs:body.expiresAtMs};
}
export function verifyMemberRescheduleOffer(binding:Binding,token:unknown,env:OfferEnvironment={SESSION_SECRET:process.env.SESSION_SECRET},nowMs=Date.now()):{approvedOffer:Offer;offerFingerprint:string}{
  const reject=()=>Error('OFFER_INVALID');
  if(typeof token!=='string'||token.length>2048||!positive(nowMs)||!/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]{43}$/.test(token))throw reject();
  const k=key(env),[encoded,sig]=token.split('.');
  if(!same(sig,mac(k,'member-reschedule-offer-v1',encoded)))throw reject();
  let body:Target&{v:number;owner:string;expiresAtMs:number};
  try{body=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));}catch{throw reject();}
  if(!body||body.v!==1||typeof body.owner!=='string'||!same(body.owner,ownerTag(k,binding))||!validTarget(body)||
     !positive(body.expiresAtMs)||body.expiresAtMs<=nowMs||body.expiresAtMs>nowMs+ttlMs)throw reject();
  const approvedOffer={tenantId:binding.tenantId,accountId:binding.accountId,clientId:binding.clientId,
    bookingCode:body.bookingCode,sourceRevision:body.sourceRevision,branchCode:body.branchCode,barberId:body.barberId,workDate:body.workDate,
    time:body.time, dayOffset:body.dayOffset,startMs:body.startMs,endMs:body.endMs,serviceTermsFingerprint:body.serviceTermsFingerprint,
    expiresAtMs:body.expiresAtMs};
  return {approvedOffer,offerFingerprint:createHash('sha256').update(token).digest('hex')};
}
