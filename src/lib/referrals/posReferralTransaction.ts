import 'server-only';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import type { InvoiceItemsTotals } from '@/lib/sales/service-line-totals';
import {hasUnsupportedDynamicQuote} from './dynamicPosPreviewContract';
import { ReferralCheckoutError, priceFirstVisitReferral, priceReferralRewardVoucher } from './referralCheckoutPolicy';
import { prepareReferralSaleTransaction, finalizeReferralSaleTransaction, type ReferralSalePreparation } from './referralSaleTransaction.service';

export type PosReferralSaleFields = {
  tenantId?: string;
  referralCode?: string|null;
  referralVoucherId?: number|null;
  dynamicReferralQuote?:unknown;
};
type Input = PosReferralSaleFields & {
  clientId:number|null;
  decemberClaim?:unknown;
  items:Array<{proId:number;sPrice:number;qty:number;bonus:number;dis:number;disVal:number}>;
  computed:InvoiceItemsTotals;
  activeAllocations:Array<{paymentMethodId:number;amount:number}>;
  headerPaymentMethodId:number;
  isSplitPayment:boolean;
  notes2?:string;
};
const conflict=()=>new ReferralCheckoutError('REFERRAL_DISCOUNT_CONFLICT','خصم الإحالة لا يجتمع مع أي عرض أو خصم آخر');

/** Shared by both authoritative sale writers; no independent transaction. */
export async function preparePosReferral(tx:Transaction,input:Input):Promise<ReferralSalePreparation|null>{
  if(hasUnsupportedDynamicQuote(input))throw new ReferralCheckoutError('REFERRALS_DISABLED','العرض الديناميكي للمعاينة فقط',503);
  const discounted=input.referralCode!=null||input.referralVoucherId!=null;
  if(discounted){
    if(input.decemberClaim||input.notes2?.includes('[groomPackage]')||(input.referralCode!=null&&input.referralVoucherId!=null))throw conflict();
    const lines=input.items.map(i=>({sPrice:i.sPrice,qty:i.qty,bonus:i.bonus,discountPercent:i.dis,discountValue:i.disVal}));
    const expected=input.referralCode!=null?priceFirstVisitReferral(lines,{}):priceReferralRewardVoucher(lines,{});
    const actual=input.computed;
    if(actual.headerDiscountPercent!==expected.headerDiscountPercent||actual.headerDiscountValue!==expected.headerDiscountValue||
       actual.subTotal!==expected.subTotal||actual.grandTotal!==expected.grandTotal||
       actual.lines.length!==expected.lines.length||actual.lines.some((line,i)=>line.discountValue!==expected.lines[i].discountValue||
         line.discountPercent!==expected.lines[i].discountPercent||line.grossAmount!==expected.lines[i].grossAmount||line.netAmount!==expected.lines[i].netAmount))throw conflict();
  }
  const prep=await prepareReferralSaleTransaction(tx,input);
  if(discounted&&prep){
    const ids=[...new Set([...input.activeAllocations.map(p=>p.paymentMethodId),input.headerPaymentMethodId])];
    if(!ids.length||ids.some(id=>!Number.isSafeInteger(id)||id<=0||id>2147483647))throw conflict();
    const q=new sql.Request(tx).input('tenant',sql.UniqueIdentifier,prep.tenantId);
    const bind=ids.map((id,i)=>{q.input('method'+i,sql.Int,id);return '@method'+i;});
    const owned=await q.query(`SELECT PaymentID FROM dbo.TblPaymentMethods WITH (HOLDLOCK)
      WHERE TenantId=@tenant AND PaymentID IN (${bind.join(',')})`);
    const ownedIds=new Set(owned.recordset.map((row:{PaymentID:number})=>Number(row.PaymentID)));
    if(input.activeAllocations.some(p=>!ownedIds.has(p.paymentMethodId)))throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE','طريقة الدفع لا تتبع المنشأة',404);
    if(!ownedIds.has(input.headerPaymentMethodId)){
      if(input.isSplitPayment)throw new ReferralCheckoutError('REFERRAL_SPLIT_CONFIG_UNAVAILABLE','حساب تسوية الدفع المختلط غير مهيأ للمنشأة. اختر طريقة دفع واحدة أو راجع الإدارة.',409);
      throw new ReferralCheckoutError('REFERRAL_NOT_ELIGIBLE','طريقة الدفع لا تتبع المنشأة',404);
    }
  }
  return prep;
}
export async function finalizePosReferral(tx:Transaction,prep:ReferralSalePreparation|null,invoice:{invID:number;invType:string;expectedGrandTotal:number}){
  // Free December invoices cannot qualify as a paid visit or generate a reward.
  if(prep&&!prep.reservation&&!prep.voucherReservation&&invoice.expectedGrandTotal===0)return;
  await finalizeReferralSaleTransaction(tx,prep,invoice);
}
