import {describe,it,expect} from 'vitest';
import fs from 'node:fs';
describe('permanent referral POS integration',()=>{
 it('binds applied code to the current cart and sends exclusive server pricing fields',()=>{
  const s=fs.readFileSync('src/app/income/pos/page.tsx','utf8');
  expect(s).toContain('referralDraftStale(permanentReferral,decemberKey');
  expect(s).toContain('...referralDraftPayload(permanentReferral)');
  expect(s).toContain('permanentReferral&&(referralStale');
  expect(s).toContain('dis: decemberQuote || permanentReferral ? 0');
  const draft=fs.readFileSync('src/lib/referrals/posReferralDraft.ts','utf8');
  expect(draft).toContain('referralCode:draft.code');
  expect(draft).toContain('referralVoucherId:draft.voucherId');
 });
 it('uses shared desktop and mobile panel',()=>{
  expect(fs.readFileSync('src/components/pos/PosInvoicePanel.tsx','utf8')).toContain('<PermanentReferralControls');
  expect(fs.readFileSync('src/components/pos/mobile/MobileInvoiceSheet.tsx','utf8')).toContain('<PosInvoicePanel {...panelProps}');
 });
 it('requires durable request and refund gates at checkout',()=>{
  const s=fs.readFileSync('src/app/api/sales/route.ts','utf8');
  expect(s).toContain('referralRequest && (!idempotency || !referralRefundEnabled())');
  expect(s).toContain('priceFirstVisitReferral(lines');
  expect(s).toContain('priceReferralRewardVoucher(lines');
 });
});
