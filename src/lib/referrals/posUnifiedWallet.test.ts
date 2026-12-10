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
 it.each([
  {...wallet,clientId:8},{...wallet,disposableCheckout:false},{...wallet,financiallyEnabled:true},
  {...wallet,promoCreditMinor:2001},{...wallet,coins:-1},{...wallet,coins:1.001},
  {...wallet,vouchers:[voucher,voucher]},{...wallet,vouchers:[{...voucher,source:'LEGACY'}]},
  {...wallet,vouchers:[{...voucher,discountBps:10000}]},{...wallet,vouchers:[{...voucher,redemptionEnabled:'true'}]},
 ])('rejects invalid or mismatched wallet %#',raw=>expect(()=>parseUnifiedPosWallet(raw,7)).toThrow());
 it.each(['','0','-1','1e3','0.001','1,20',' 1','10000000'])('rejects noncanonical credit %s',raw=>expect(parseCreditInputMinor(raw)).toBeNull());
 it.each([['0.01',1],['30',3000],['30.25',3025],['9999999.99',999999999]])('parses exact credit %s',(raw,minor)=>expect(parseCreditInputMinor(raw as string)).toBe(minor));
});
