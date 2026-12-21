/** Current customer segments. Thresholds are encoded in immutable draft keys,
 * not mutable global definitions. No dates, marketing phone lists or client claims.
 */
export const referralFixedSegments=[
 {key:'PAID_CUSTOMER',label:'عميل لديه فاتورة مدفوعة'},
 {key:'NO_PAID_VISITS',label:'بدون فواتير مدفوعة'},
 {key:'LOYALTY_ACTIVE',label:'حساب نقاط نشط'},
 {key:'CUT_CLUB_LINKED',label:'عضوية CUT CLUB مرتبطة'},
] as const;
type FixedSegment=typeof referralFixedSegments[number]['key'];
export type SegmentRule={kind:'FIXED';key:FixedSegment}|{kind:'VISITS'|'SPEND_MINOR';minimum:number};
export type CustomerSegmentFacts={paidInvoiceCount:number;paidSpendMinor:number;loyaltyActive:boolean;cutClubLinked:boolean};
export function parseReferralSegment(key:string):SegmentRule{
 const fixed=referralFixedSegments.find(s=>s.key===key);
 if(fixed)return {kind:'FIXED',key:fixed.key};
 const m=/^(VISITS|SPEND_MINOR)_AT_LEAST_([1-9][0-9]{0,9})$/.exec(key);
 if(!m||Number(m[2])>1000000000)throw Error('UNSUPPORTED_REFERRAL_SEGMENT');
 return {kind:m[1] as 'VISITS'|'SPEND_MINOR',minimum:Number(m[2])};
}
export function matchCustomerSegments(keys:readonly string[],facts:CustomerSegmentFacts):string[]{
 if(!Number.isSafeInteger(facts.paidInvoiceCount)||facts.paidInvoiceCount<0||
   !Number.isSafeInteger(facts.paidSpendMinor)||facts.paidSpendMinor<0||
   (facts.paidInvoiceCount===0)!==(facts.paidSpendMinor===0)||
   typeof facts.loyaltyActive!=='boolean'||typeof facts.cutClubLinked!=='boolean'||
   !Array.isArray(keys)||keys.length>100||new Set(keys).size!==keys.length)throw Error('INVALID_CUSTOMER_SEGMENT_FACTS');
 return keys.filter(key=>{
  const r=parseReferralSegment(key);
  if(r.kind==='VISITS')return facts.paidInvoiceCount>=r.minimum;
  if(r.kind==='SPEND_MINOR')return facts.paidSpendMinor>=r.minimum;
  if(r.kind!=='FIXED')throw Error('UNSUPPORTED_REFERRAL_SEGMENT');
  switch(r.key){
   case 'PAID_CUSTOMER':return facts.paidInvoiceCount>0;
   case 'NO_PAID_VISITS':return facts.paidInvoiceCount===0;
   case 'LOYALTY_ACTIVE':return facts.loyaltyActive;
   case 'CUT_CLUB_LINKED':return facts.cutClubLinked;
  }
 });
}
