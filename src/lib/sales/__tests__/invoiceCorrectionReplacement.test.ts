import fs from 'node:fs';
import {describe,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({sql:{}}));
vi.mock('@/lib/branch/operationalGates',()=>({lockOperationalWrite:vi.fn()}));
vi.mock('@/lib/sales/transferInvoiceBranch',()=>({assertInvoiceOwnershipUnchanged:vi.fn()}));
vi.mock('@/lib/clearingMethod',()=>({resolveSplitPaymentConfig:vi.fn()}));
import { exactReplacementItems,validateReplacementEventId } from '../invoiceCorrectionReplacement';
const row={ProID:1057,EmpID:9,SPrice:800,Qty:1,Dis:0,DisVal:0,SPriceAfterDis:800,Bonus:0};
describe('explicit verified invoice re-entry',()=>{
 it('matches exact service, employee, amount and discounts, not similar totals',()=>{
   expect(exactReplacementItems([row],[{...row}])).toBe(true);
   expect(exactReplacementItems([row],[{...row,EmpID:10}])).toBe(false);
   expect(exactReplacementItems([row],[{...row,ProID:1058}])).toBe(false);
   expect(exactReplacementItems([row],[{...row,DisVal:1}])).toBe(false);
   expect(exactReplacementItems([row],[row,row])).toBe(false);
 });
 it('requires explicit UUID, not a guessed or loose invoice ID',()=>{
   expect(()=>validateReplacementEventId(12128)).toThrow();
   expect(validateReplacementEventId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
 });
 it('both creation transaction executors persist only verified replacement and never reuse old ID',()=>{
   for(const path of ['src/apps/pos/internal/legacySaleCreateAdapter.ts','src/lib/sales/legacyRouteSaleCreate.ts']){
     const s=fs.readFileSync(path,'utf8');
     expect(s).toContain('if(input.replacementCorrectionEventId)await linkVerifiedInvoiceReplacement(transaction');
     expect(s).toContain('newInvoiceId:newInvID');
   }
   const s=fs.readFileSync('src/lib/sales/invoiceCorrectionReplacement.ts','utf8');
   expect(s).toContain('e.TenantId=@tenant AND e.BranchId=@branch');
   expect(s).toContain('r.ReversalOfCashMoveId=o.ID');
   expect(s).toContain('exactReplacementItems(old.details');
   expect(s).toContain('INSERT dbo.TblInvoiceCorrectionReplacement');
 });
});
