import type {DynamicReferralFinancialQuote} from './dynamicPosPreviewContract';
export type PosReferralDraft=
 |{key:string;percent:number;code:string;dynamicQuote?:DynamicReferralFinancialQuote}
 |{key:string;percent:number;voucherId:number;dynamicQuote?:{kind:'VOUCHER_REDEMPTION';discountBps:number}}
 |{key:string;percent:number;creditMinor:number;dynamicQuote:{kind:'CREDIT_REDEMPTION';amountMinor:number}};
type Totals={subTotal:number;headerDiscountValue:number;grandTotal:number};
/** Shared between the actual POS page and its isolated browser acceptance.
 * Never use a stale draft or send locally computed money as an authorization. */
export function referralDraftStale(draft:PosReferralDraft|null,key:string,percent:number,totals:Totals,conflictingOffer:boolean){
 return !!draft&&(draft.key!==key||percent!==draft.percent||
  Math.round(totals.headerDiscountValue*100)!==('creditMinor' in draft?draft.creditMinor:Math.round(totals.subTotal*draft.percent))||
  ('code' in draft&&!!draft.dynamicQuote&&Math.round(totals.grandTotal*100)!==draft.dynamicQuote.grandTotalMinor)||conflictingOffer);
}
export function referralDraftPayload(draft:PosReferralDraft|null){
 if(!draft)return {};
 if('code' in draft)return {referralCode:draft.code,...(draft.dynamicQuote?{dynamicReferralQuote:draft.dynamicQuote}:{})};
 if('voucherId' in draft)return {referralVoucherId:draft.voucherId,...(draft.dynamicQuote?{dynamicReferralQuote:draft.dynamicQuote}:{})};
 return {dynamicReferralQuote:draft.dynamicQuote};
}
