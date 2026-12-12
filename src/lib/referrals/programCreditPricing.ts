import {computeInvoiceItemsTotals,type InvoiceItemForTotals} from '@/lib/sales/service-line-totals';
import {priceReferralAtBasisPoints,ReferralCheckoutError} from './referralCheckoutPolicy';
/** EGP promotional credit is a fixed discount, not a payment method. */
export function priceReferralCredit(items:InvoiceItemForTotals[],header:{discountPercent?:number|null;discountValue?:number|null},amountMinor:number){
 const base=priceReferralAtBasisPoints(items,header,0);
 if(!Number.isSafeInteger(amountMinor)||amountMinor<1||amountMinor>1000000000||
    !Number.isSafeInteger(Math.round(base.grandTotal*100))||amountMinor>=Math.round(base.grandTotal*100)){
  throw new ReferralCheckoutError('REFERRAL_INVALID_ITEMS','رصيد الإحالة يجب أن يترك مبلغًا موجبًا للدفع',400);
 }
 const totals=computeInvoiceItemsTotals(items,{discountValue:amountMinor/100});
 if(Math.round(totals.headerDiscountValue*100)!==amountMinor||totals.grandTotal<=0)throw new ReferralCheckoutError('REFERRAL_INVALID_ITEMS','خصم الرصيد غير صالح',400);
 return totals;
}
