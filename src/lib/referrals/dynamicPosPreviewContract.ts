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
