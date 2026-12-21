import {describe,it,expect} from 'vitest';
import {parseUnifiedPosWallet,parseCreditInputMinor} from './posUnifiedWallet';
const voucher={voucherId:1,discountBps:3000,source:'PROGRAM',redemptionEnabled:true};
const wallet={ok:true,previewOnly:true,disposableCheckout:true,financiallyEnabled:false,clientId:7,
 coins:550,promoCreditMinor:2000,creditEarnedMinor:5000,creditSpentMinor:3000,
 creditCheckoutAvailable:true,vouchers:[voucher]};
describe('unified cashier reward snapshot',()=>{
 it('keeps coins and currency separate and accepts exact provenance',()=>{
  expect(parseUnifiedPosWallet(wallet,7)).toEqual({coins:550,promoCreditMinor:2000,creditCheckoutAvailable:true,vouchers:[voucher]});
 });
 it('accepts only a non-spendable snapshot in normal runtime read-only mode',()=>{
  const read={...wallet,disposableCheckout:false,creditCheckoutAvailable:false,vouchers:[{...voucher,redemptionEnabled:false}]};
  expect(parseUnifiedPosWallet(read,7,true)).toMatchObject({coins:550,promoCreditMinor:2000,creditCheckoutAvailable:false});
  for(const raw of [wallet,{...read,creditCheckoutAvailable:true},{...read,vouchers:[voucher]},{...read,clientId:8}])expect(()=>parseUnifiedPosWallet(raw,7,true)).toThrow();
 });
 it('allows only program vouchers in the explicitly scoped staging wallet',()=>{
  const {disposableCheckout,...base}=wallet;expect(disposableCheckout).toBe(true);
  const legacy={voucherId:2,discountBps:2000,source:'LEGACY',redemptionEnabled:false};
  const pilot={...base,stagingVoucherPilot:true,creditCheckoutAvailable:false,vouchers:[voucher,legacy]};
  expect(parseUnifiedPosWallet(pilot,7,false,true)).toMatchObject({creditCheckoutAvailable:false,vouchers:[voucher,legacy]});
  for(const invalid of [wallet,{...pilot,disposableCheckout:true},{...pilot,creditCheckoutAvailable:true},{...pilot,vouchers:[{...legacy,redemptionEnabled:true}]},{...pilot,clientId:8}])expect(()=>parseUnifiedPosWallet(invalid,7,false,true)).toThrow();
  const creditPilot={...pilot,stagingCreditSpendPilot:true,creditCheckoutAvailable:true};
  expect(parseUnifiedPosWallet(creditPilot,7,false,true)).toMatchObject({creditCheckoutAvailable:true});
  expect(()=>parseUnifiedPosWallet({...pilot,stagingCreditSpendPilot:true},7,false,true)).toThrow();
  expect(()=>parseUnifiedPosWallet({...wallet,stagingCreditSpendPilot:true},7)).toThrow();
  expect(()=>parseUnifiedPosWallet(pilot,7)).toThrow();
  expect(()=>parseUnifiedPosWallet(pilot,7,true,true)).toThrow();
 });
 it.each([
  {...wallet,clientId:8},{...wallet,disposableCheckout:false},{...wallet,financiallyEnabled:true},
  {...wallet,promoCreditMinor:2001},{...wallet,coins:-1},{...wallet,coins:1.001},
  {...wallet,vouchers:[voucher,voucher]},{...wallet,vouchers:[{...voucher,source:'LEGACY'}]},
  {...wallet,vouchers:[{...voucher,discountBps:10000}]},{...wallet,vouchers:[{...voucher,redemptionEnabled:'true'}]},
 ])('rejects invalid or mismatched wallet %#',raw=>expect(()=>parseUnifiedPosWallet(raw,7)).toThrow());
 it.each(['','0','-1','1e3','0.001','1,20',' 1','10000000'])('rejects noncanonical credit %s',raw=>expect(parseCreditInputMinor(raw)).toBeNull());
 it.each([['0.01',1],['30',3000],['30.25',3025],['9999999.99',999999999]])('parses exact credit %s',(raw,minor)=>expect(parseCreditInputMinor(raw as string)).toBe(minor));
});

import {createVoucherDraft,createCreditDraft,createCampaignDraft,referralDraftStale,referralDraftPayload} from './posReferralDraft';
import {computeInvoiceItemsTotals} from '@/lib/sales/service-line-totals';
describe('shared cashier referral draft',()=>{
 const v={voucherId:11,discountBps:3000,source:'PROGRAM' as const,redemptionEnabled:true};
 const quote={programId:'11111111-1111-4111-8111-111111111111',version:1,lifecycleRevision:2,friendDiscountBps:4000,grandTotalMinor:12000,unit:'COINS',awardUnits:250,monthKey:'2026-12'};
 const code='CUT-1123456789ABCDEF01234567';
 it('uses canonical amounts and exact exclusive payloads for all reward types',()=>{
  const items=[{sPrice:200,qty:1}];
  const drafts=[createVoucherDraft('cart',200,v),createCreditDraft('cart',200,3000),createCampaignDraft('cart',200,code,quote)];
  for(const [i,d] of drafts.entries()){
   expect(d).not.toBeNull();if(!d)throw Error('MISSING_DRAFT');
   const totals=computeInvoiceItemsTotals(items,'creditMinor' in d?{discountValue:d.creditMinor/100}:{discountPercent:d.percent});
   expect(totals.grandTotal).toBe([140,170,120][i]);
   expect(referralDraftStale(d,'cart',d.percent,totals,false)).toBe(false);
   expect(referralDraftStale(d,'changed-client-or-cart',d.percent,totals,false)).toBe(true);
   expect(referralDraftStale(d,'cart',d.percent,totals,true)).toBe(true);
  }
  expect(referralDraftPayload(drafts[0])).toEqual({referralVoucherId:11,dynamicReferralQuote:{kind:'VOUCHER_REDEMPTION',discountBps:3000}});
  expect(referralDraftPayload(drafts[1])).toEqual({dynamicReferralQuote:{kind:'CREDIT_REDEMPTION',amountMinor:3000}});
  expect(referralDraftPayload(drafts[2])).toEqual({referralCode:code,dynamicReferralQuote:quote});
 });
 it('rejects wrong provenance, unavailable vouchers and zero payable after rounding',()=>{
  expect(createVoucherDraft('cart',200,{...v,source:'LEGACY'})).toBeNull();
  expect(createVoucherDraft('cart',200,{...v,redemptionEnabled:false})).toBeNull();
  expect(createVoucherDraft('cart',0.01,{...v,discountBps:9999})).toBeNull();
  expect(createCreditDraft('cart',200,20000)).toBeNull();
  expect(createCreditDraft('cart',200,30.5)).toBeNull();
  expect(createCampaignDraft('cart',200,code,{...quote,grandTotalMinor:11999})).toBeNull();
 });
 it('keeps exact fixed credit even when its display percentage rounds',()=>{
  const draft=createCreditDraft('cart',199.99,3000)!;
  const totals=computeInvoiceItemsTotals([{sPrice:199.99,qty:1}],{discountValue:30});
  expect(totals.grandTotal).toBe(169.99);
  expect(referralDraftStale(draft,'cart',draft.percent,totals,false)).toBe(false);
  expect(referralDraftStale(draft,'cart',draft.percent,{...totals,grandTotal:0},false)).toBe(true);
 });
});
