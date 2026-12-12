import {DraftError} from './programDraftContract';
export const MAX_POS_REFERRAL_PREVIEW_BYTES=24576;
const invalid=():never=>{throw new DraftError('INVALID_DYNAMIC_PREVIEW',400);};
const obj=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))return invalid();return v as Record<string,unknown>;};
const exact=(v:Record<string,unknown>,keys:string[])=>{if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(v,k)))invalid();};
const id=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=2147483647;
const money=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=10000000&&Math.round(v*100)/100===v;
/** Strict diagnostic cart. No tenant/branch, discounts, payment or eligibility claims. */
export function parseDynamicPosPreview(raw:unknown){
 const body=obj(raw);exact(body,['clientId','code','items']);
 if(!id(body.clientId)||typeof body.code!=='string'||!/^CUT-[0-9A-F]{24}$/.test(body.code.trim().toUpperCase())||
   !Array.isArray(body.items)||body.items.length<1||body.items.length>100)return invalid();
 const lines=body.items.map((v:unknown)=>{
  const item=obj(v);exact(item,['proId','sPrice','qty','bonus']);
  if(!id(item.proId)||!id(item.qty)||item.qty>100||!money(item.sPrice)||item.sPrice<=0||!money(item.bonus))return invalid();
  return {proId:item.proId,qty:item.qty,sPrice:item.sPrice,bonus:item.bonus};
 });
 return {clientId:body.clientId,code:body.code.trim().toUpperCase(),lines};
}
/** Until both authoritative writers implement quote binding, never ignore an
 * explicit dynamic quote (including null) and silently apply legacy pricing. */
export function hasUnsupportedDynamicQuote(raw:unknown){
 return !!raw&&typeof raw==='object'&&Object.prototype.hasOwnProperty.call(raw,'dynamicReferralQuote');
}

/** Internal financial quote, derived from locked program facts, never trusted
 * from the browser. The same exact equality check protects both fixture and
 * rollback-only POS writer paths. It does not authorize ordinary checkout. */
export type DynamicReferralFinancialQuote={programId:string;version:number;lifecycleRevision:number;friendDiscountBps:number;grandTotalMinor:number;unit:string;awardUnits:number;monthKey:string};
const financialQuoteKeys=['programId','version','lifecycleRevision','friendDiscountBps','grandTotalMinor','unit','awardUnits','monthKey'] as const;
export function matchesDynamicReferralFinancialQuote(authoritative:DynamicReferralFinancialQuote,expected:unknown):boolean{
 if(!expected||typeof expected!=='object'||Array.isArray(expected))return false;
 const value=expected as Record<string,unknown>;
 const proto=Object.getPrototypeOf(value);
 if(proto!==Object.prototype&&proto!==null)return false;
 return Reflect.ownKeys(value).length===financialQuoteKeys.length&&financialQuoteKeys.every(k=>
  Object.prototype.hasOwnProperty.call(value,k)&&value[k]===authoritative[k]);
}

/** Browser admission is explicit, limited to the disposable checkout response.
 * The backend re-evaluates every field under the invoice transaction. */
export function parseDisposableDynamicCheckoutResponse(raw:unknown):DynamicReferralFinancialQuote|null{
 return parseAdmittedDynamicQuote(raw,'disposable');
}
/** Separate response marker for the synthetic staging pilot; ordinary UI never uses this decoder. */
export function parseStagingVoucherPilotResponse(raw:unknown):DynamicReferralFinancialQuote|null{
 return parseAdmittedDynamicQuote(raw,'staging');
}
/** Explicit acceptance decoder for synthetic credit award tests only. */
export function parseStagingCreditAwardPilotResponse(raw:unknown):DynamicReferralFinancialQuote|null{
 return parseAdmittedDynamicQuote(raw,'staging-credit');
}
/** Explicit synthetic coin award quote, not a redemption authorization. */
export function parseStagingCoinAwardPilotResponse(raw:unknown):DynamicReferralFinancialQuote|null{
 return parseAdmittedDynamicQuote(raw,'staging-coins');
}
function parseAdmittedDynamicQuote(raw:unknown,mode:'disposable'|'staging'|'staging-credit'|'staging-coins'):DynamicReferralFinancialQuote|null{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
 const r=raw as Record<string,unknown>,q=r.quote as Record<string,unknown>|null;
 const has=(key:string)=>Object.prototype.hasOwnProperty.call(r,key);
 const markers=['stagingVoucherPilot','stagingCreditAwardPilot','stagingCoinAwardPilot'];
 const expectedMarker=mode==='staging'?'stagingVoucherPilot':mode==='staging-credit'?'stagingCreditAwardPilot':'stagingCoinAwardPilot';
 const expectedUnit=mode==='staging'?'VOUCHER_BPS':mode==='staging-credit'?'CREDIT_MINOR':'COINS';
 const admitted=mode==='disposable'?r.disposableCheckout===true&&!markers.some(has):
  !has('disposableCheckout')&&r.previewOnly===true&&r.financiallyEnabled===false&&q?.unit===expectedUnit&&
  r[expectedMarker]===true&&!markers.some(k=>k!==expectedMarker&&has(k));
 if(r.ok!==true||r.kind!=='MATCH'||r.checkoutAvailable!==true||!admitted||!q||
    typeof q!=='object'||Array.isArray(q)||Object.keys(q).length!==financialQuoteKeys.length||
    !financialQuoteKeys.every(k=>Object.prototype.hasOwnProperty.call(q,k)))return null;
 const bounded=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
 if(typeof q.programId!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q.programId)||
    !bounded(q.version,1,10000)||!bounded(q.lifecycleRevision,1,1000000)||!bounded(q.friendDiscountBps,0,9999)||
    !bounded(q.grandTotalMinor,1,Number.MAX_SAFE_INTEGER)||!['VOUCHER_BPS','CREDIT_MINOR','COINS'].includes(String(q.unit))||!bounded(q.awardUnits,q.unit==='VOUCHER_BPS'?1:0,q.unit==='VOUCHER_BPS'?9999:1000000000)||
    typeof q.monthKey!=='string'||! /^\d{4}-(0[1-9]|1[0-2])$/.test(q.monthKey)||
    r.programId!==q.programId||r.version!==q.version||r.lifecycleRevision!==q.lifecycleRevision||
    r.friendDiscountBps!==q.friendDiscountBps||r.payableMinor!==q.grandTotalMinor||
    !bounded(r.subtotalMinor,1,Number.MAX_SAFE_INTEGER)||!bounded(r.discountMinor,0,Number.MAX_SAFE_INTEGER)||
    Number(r.subtotalMinor)-Number(r.discountMinor)!==q.grandTotalMinor)return null;
 return q as DynamicReferralFinancialQuote;
}

/** Diagnostic pricing is deliberately a different shape from a checkout quote. */
export type DynamicReferralReadPreview={friendDiscountBps:number;subtotalMinor:number;discountMinor:number;payableMinor:number};
export function parseDynamicReferralReadPreview(raw:unknown):DynamicReferralReadPreview|null{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
 const r=raw as Record<string,unknown>;
 if(r.ok!==true||r.kind!=='MATCH'||r.previewOnly!==true||r.financiallyEnabled!==false||
    r.checkoutAvailable!==false||Object.prototype.hasOwnProperty.call(r,'quote')||
    Object.prototype.hasOwnProperty.call(r,'disposableCheckout')||Object.prototype.hasOwnProperty.call(r,'stagingVoucherPilot')||Object.prototype.hasOwnProperty.call(r,'stagingCreditAwardPilot')||Object.prototype.hasOwnProperty.call(r,'stagingCoinAwardPilot'))return null;
 const bounded=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
 if(!bounded(r.friendDiscountBps,0,9999)||!bounded(r.subtotalMinor,1,Number.MAX_SAFE_INTEGER)||
    !bounded(r.discountMinor,0,Number.MAX_SAFE_INTEGER)||!bounded(r.payableMinor,1,Number.MAX_SAFE_INTEGER)||
    r.subtotalMinor-r.discountMinor!==r.payableMinor)return null;
 return {friendDiscountBps:r.friendDiscountBps,subtotalMinor:r.subtotalMinor,discountMinor:r.discountMinor,payableMinor:r.payableMinor};
}
