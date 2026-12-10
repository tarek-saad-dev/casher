import fs from 'node:fs';
import {describe,it,expect} from 'vitest';
const read=(p:string)=>fs.readFileSync(p,'utf8');
describe('unified referral refund and durable POS request wiring',()=>{
  it.each(['src/apps/pos/application/createSale.ts','src/lib/sales/legacyRouteSaleCreate.ts'])('reserves before the writer and completes before commit: %s',p=>{
    const s=read(p),a=s.indexOf('await reserveSaleRequest(transaction'),b=s.indexOf('const { invID, invType, targetRecalcScopes } = await execute'),c=s.indexOf('await completeSaleRequest(transaction');
    expect(a).toBeGreaterThan(-1);expect(b).toBeGreaterThan(a);expect(c).toBeGreaterThan(b);
    expect(s.indexOf('await transaction.commit()',c)).toBeGreaterThan(c);
    expect(s.indexOf('return reservation.result')).toBeLessThan(b);
  });
  it('probes prior request before opening a new sale, and skips handoff on replay',()=>{
    const s=read('src/app/api/sales/route.ts');
    expect(s.indexOf('await lookupCommittedSaleReplay')).toBeLessThan(s.indexOf('await resolveBranchDayAndShiftForWrite'));
    expect(s.indexOf('if (result.replayed)')).toBeLessThan(s.indexOf('await markHandoffCharged'));
  });
  it('keeps December guards and referral reversal inside audited mutation',()=>{
    const s=read('src/app/api/sales/[id]/route.ts');
    expect(s).toContain('await assertReferralInvoiceNotMutated(transaction, String(sessionUser.TenantId), invID)');
    expect(s).toContain('await getReferralRefundAuditSnapshot(transaction, String(session.TenantId), invID)');
    expect(s.indexOf("await guardDecemberInvoiceMutation(transaction, invID, 'delete')")).toBeLessThan(s.indexOf('await reverseReferralInvoiceOnFullRefund(transaction'));
    expect(s.indexOf('await reverseReferralInvoiceOnFullRefund(transaction')).toBeLessThan(s.indexOf('? deleteSale(transaction'));
  });
});
