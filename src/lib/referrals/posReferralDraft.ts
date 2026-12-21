import type {DynamicReferralFinancialQuote} from './dynamicPosPreviewContract';
import type {UnifiedPosVoucher} from './posUnifiedWallet';
import {resolveHeaderDiscount} from '@/lib/sales/service-line-totals';
export type PosReferralDraft=
 |{key:string;percent:number;code:string;dynamicQuote?:DynamicReferralFinancialQuote}
 |{key:string;percent:number;voucherId:number;dynamicQuote?:{kind:'VOUCHER_REDEMPTION';discountBps:number}}
 |{key:string;percent:number;creditMinor:number;dynamicQuote:{kind:'CREDIT_REDEMPTION';amountMinor:number}};
type Totals={subTotal:number;headerDiscountValue:number;grandTotal:number};
const minor=(n:number)=>Math.round(n*100);
const validMinor=(n:number)=>Number.isSafeInteger(n)&&n>0;
const validBps=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<10000;
const validBase=(base:number)=>Number.isFinite(base)&&validMinor(minor(base));
function payable(base:number,percent:number){return minor(base)-minor(resolveHeaderDiscount(base,{discountPercent:percent}).discountValue);}
/** Same draft creation rules for both desktop/mobile controls and browser acceptance. */
export function createVoucherDraft(key:string,subtotal:number,v:UnifiedPosVoucher):PosReferralDraft|null{
 if(!validBase(subtotal)||!v.redemptionEnabled||!validMinor(v.voucherId)||!validBps(v.discountBps)||v.discountBps===0||
   !['LEGACY','PROGRAM'].includes(v.source)||(v.source==='LEGACY'&&v.discountBps!==2000)||payable(subtotal,v.discountBps/100)<=0)return null;
 return {key,percent:v.discountBps/100,voucherId:v.voucherId,...(v.source==='PROGRAM'?{dynamicQuote:{kind:'VOUCHER_REDEMPTION' as const,discountBps:v.discountBps}}:{})};
}
export function createCreditDraft(key:string,subtotal:number,amountMinor:number):PosReferralDraft|null{
 if(!validBase(subtotal)||!validMinor(amountMinor)||amountMinor>1000000000||amountMinor>=minor(subtotal))return null;
 const percent=resolveHeaderDiscount(subtotal,{discountValue:amountMinor/100}).discountPercent;
 return {key,percent,creditMinor:amountMinor,dynamicQuote:{kind:'CREDIT_REDEMPTION',amountMinor}};
}
export function createCampaignDraft(key:string,subtotal:number,code:string,quote:DynamicReferralFinancialQuote):PosReferralDraft|null{
 if(!validBase(subtotal)||!/^CUT-[0-9A-F]{24}$/.test(code)||!validBps(quote.friendDiscountBps)||
   !validMinor(quote.grandTotalMinor)||payable(subtotal,quote.friendDiscountBps/100)!==quote.grandTotalMinor)return null;
 return {key,percent:quote.friendDiscountBps/100,code,dynamicQuote:quote};
}
/** Shared between the actual POS page and its isolated browser acceptance.
 * Never use a stale draft or send locally computed money as an authorization. */
export function referralDraftStale(draft:PosReferralDraft|null,key:string,percent:number,totals:Totals,conflictingOffer:boolean){
 return !!draft&&(draft.key!==key||percent!==draft.percent||!validBase(totals.subTotal)||!validMinor(minor(totals.grandTotal))||
  minor(totals.headerDiscountValue)!==('creditMinor' in draft?draft.creditMinor:minor(resolveHeaderDiscount(totals.subTotal,{discountPercent:draft.percent}).discountValue))||
  ('code' in draft&&!!draft.dynamicQuote&&Math.round(totals.grandTotal*100)!==draft.dynamicQuote.grandTotalMinor)||conflictingOffer);
}
export function referralDraftPayload(draft:PosReferralDraft|null){
 if(!draft)return {};
 if('code' in draft)return {referralCode:draft.code,...(draft.dynamicQuote?{dynamicReferralQuote:draft.dynamicQuote}:{})};
 if('voucherId' in draft)return {referralVoucherId:draft.voucherId,...(draft.dynamicQuote?{dynamicReferralQuote:draft.dynamicQuote}:{})};
 return {dynamicReferralQuote:draft.dynamicQuote};
}
