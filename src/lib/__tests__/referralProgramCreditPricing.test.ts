import {describe,it,expect} from 'vitest';
import {priceReferralCredit} from '@/lib/referrals/programCreditPricing';
const items=[{sPrice:200,qty:1,bonus:0}];
describe('promotional EGP credit canonical pricing',()=>{
 it('uses an exact fixed discount rather than a percentage or payment',()=>{
  expect(priceReferralCredit(items,{},3000)).toMatchObject({subTotal:200,headerDiscountValue:30,headerDiscountPercent:15,grandTotal:170});
  expect(priceReferralCredit([{sPrice:100.01,qty:1}],{},1234)).toMatchObject({headerDiscountValue:12.34,grandTotal:87.67});
 });
 it('rejects invalid, zero, or fully free invoice amounts',()=>{
  for(const amount of [0,-1,NaN,Infinity,1.5,20000,20001])expect(()=>priceReferralCredit(items,{},amount)).toThrow();
  expect(priceReferralCredit(items,{},19999).grandTotal).toBe(0.01);
 });
 it('rejects stacked header and line discounts',()=>{
  expect(()=>priceReferralCredit(items,{discountPercent:10},100)).toThrow();
  expect(()=>priceReferralCredit([{...items[0],discountValue:1}],{},100)).toThrow();
 });
});
