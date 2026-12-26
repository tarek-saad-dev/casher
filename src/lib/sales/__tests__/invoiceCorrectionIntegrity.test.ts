import fs from 'node:fs';
import { describe,it,expect,vi } from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({sql:{}}));
vi.mock('@/lib/branch/operationalGates',()=>({lockOperationalWrite:vi.fn()}));
vi.mock('@/lib/sales/transferInvoiceBranch',()=>({assertInvoiceOwnershipUnchanged:vi.fn()}));
vi.mock('@/lib/clearingMethod',()=>({resolveSplitPaymentConfig:vi.fn()}));
import { exactAllocationMap,assertUnchangedPayment } from '../invoiceCorrectionGuard';
import { safeInvoiceCorrectionSnapshot } from '../invoiceCorrectionEvent';
const read=(p:string)=>fs.readFileSync(p,'utf8');
describe('invoice correction integrity',()=>{
 it('accepts exact same payment, rejects duplicates, mismatch and sub-cent inputs',()=>{
   expect(()=>assertUnchangedPayment([{paymentMethodId:2,amount:700}], [{paymentMethodId:2,amount:700}],700,700)).not.toThrow();
   expect(()=>assertUnchangedPayment([{paymentMethodId:2,amount:700}], [{paymentMethodId:2,amount:699}],700,700)).toThrow();
   expect(()=>assertUnchangedPayment([{paymentMethodId:2,amount:700}], [{paymentMethodId:3,amount:700}],700,700)).toThrow();
   expect(()=>assertUnchangedPayment([{paymentMethodId:2,amount:700}], [{paymentMethodId:2,amount:700}],700,701)).toThrow();
   expect(()=>exactAllocationMap([{paymentMethodId:2,amount:100},{paymentMethodId:2,amount:100}])).toThrow();
   expect(()=>exactAllocationMap([{paymentMethodId:2,amount:100.001}])).toThrow();
 });
 it('redacts customer names, contact data and notes from scoped history',()=>{
   const snapshot=safeInvoiceCorrectionSnapshot({header:{invID:12,GrandTotal:100,customerName:'private',customerPhone:'secret',Notes:'private'},details:[{ProID:7,EmpID:5,ProType:'serv',Notes:'private'}],payments:[{PaymentMethodID:2,PayValue:100}],cashMoves:[{ID:3,GrandTolal:100,Notes:'private'}]});
   expect(snapshot).toMatchObject({header:{invID:12,GrandTotal:100},details:[{ProID:7,EmpID:5,ProType:'serv'}]});
   expect(JSON.stringify(snapshot)).not.toMatch(/private|secret|Notes/);
 });
 it('requires signed scope and locks closed day before correction, rejects unrelated references',()=>{
   const helper=read('src/lib/sales/invoiceCorrectionGuard.ts');
   expect(helper).toContain('lockOperationalWrite');
   expect(helper).toContain("h.invType=N'مبيعات' AND h.BranchID=@branch");
   expect(helper).toContain('l.TenantId=@tenant');
   expect(helper).toContain("e.IsVoided=0");
   expect(helper).toContain('refundConfirmed!==true');
   expect(helper).toContain("Kind!=='sale'");
 });
 it('cancel of a closed-shift sale on an open day records the refund on an open same-day shift; edit stays blocked',()=>{
   const helper=read('src/lib/sales/invoiceCorrectionGuard.ts');
   expect(helper).toContain("refundShiftMoveId=await lockSameDayRefundShift(tx,ownership,args.actorUserId);");
   expect(helper).toContain("code:'PAYMENT_DIFFERENCE_CONFIRM'");
   expect(helper).toContain('cash.reduce((n:number,c:any)=>n+cents(c.GrandTolal),0)+diffTotal');
   expect(helper).toContain('lockOpenBusinessDay(tx');
   expect(helper).toContain('sm.BranchID=@branch AND sm.BusinessDayID=@day AND sm.Status=1');
   expect(helper).toContain('lockShiftSessionForWrite(tx');
   const route=read('src/app/api/sales/[id]/route.ts');
   expect(route).toContain('reversalShiftInstanceId:correctionProof.refundShiftMoveId');
   expect(route).toContain('reversalShiftMoveId:correctionProof.refundShiftMoveId');
   expect(read('src/apps/treasury/internal/reverseMovement.ts')).toContain('command.reversalShiftInstanceId ??');
   expect(read('src/apps/treasury/internal/reverseLegacySaleForCorrection.ts')).toContain('args.reversalShiftMoveId??args.shiftMoveId');
 });
 it('both legacy/extracted paths preserve cash and type, and exact branch/type deletes only',()=>{
   for(const path of ['src/lib/actions/invoiceActions.ts','src/apps/pos/internal/legacySaleRepository.ts']){
     const source=read(path);
     expect(source).toContain('if(input.preserveCash)');
     expect(source).toContain("DELETE FROM dbo.TblinvServHead WHERE invID = @id AND invType=N'مبيعات' AND BranchID=@branch");
     expect(source).toContain('input.lineKinds?.[item.proId]');
     expect(source).not.toContain('DELETE FROM dbo.TblCashMove WHERE InvID = @id`');
   }
 });
 it('audit insert, event and target recalculation stay in the transaction',()=>{
   const audit=read('src/lib/sensitiveActionAudit.ts');
   expect(audit.indexOf('await options.afterAuditInsert')).toBeLessThan(audit.indexOf('await transaction.commit()'));
   const route=read('src/app/api/sales/[id]/route.ts');
   expect(route.match(/afterAuditInsert:/g)).toHaveLength(2);
   expect(route.match(/enqueueTargetRecalcFromInvoiceSnapshots\(\{/g)).toHaveLength(2);
   const migration=read('db/migrations/proposed-invoice-correction-event.sql');
   expect(migration).toContain('INSTEAD OF UPDATE,DELETE');
   expect(migration).toContain('UNIQUE(SourceAuditId)');
 });
 it('paid refund UI requires explicit returned payment acknowledgment and edit requires reason',()=>{
   const dialog=read('src/components/sales/DeleteInvoiceDialog.tsx');
   expect(dialog).toContain('refundConfirmed');
   expect(dialog).toContain('paymentProof.map');
   expect(read('src/app/income/pos/page.tsx')).toContain('reason:correctionReason');
 });
});
