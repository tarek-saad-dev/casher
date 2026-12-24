import { expect, it } from 'vitest';
import { canReadInvoiceCorrectionAudit, correctionAuditUtcBounds, invoiceCorrectionAuditSql, invoiceCorrectionRisk } from '../invoiceCorrectionAudit';

it('gates actor details to owner and manager roles (not cashier, accountant, partner-only)',()=>{
  for (const role of ['owner','manager','admin']) expect(canReadInvoiceCorrectionAudit({roles:[role],isSuperAdmin:false})).toBe(true);
  for (const role of ['cashier','accountant']) expect(canReadInvoiceCorrectionAudit({roles:[role],isSuperAdmin:false})).toBe(false);
  expect(canReadInvoiceCorrectionAudit({roles:['manager'],isSuperAdmin:true,isPartnerOnly:true})).toBe(false);
});
it('uses Cairo action day, including DST, and omits raw snapshots and free-text',()=>{
  expect(correctionAuditUtcBounds('2026-02-29')).toBeNull();
  expect(correctionAuditUtcBounds('2026-12-23')?.from.toISOString()).toBe('2026-12-22T22:00:00.000Z');
  const dst=correctionAuditUtcBounds('2026-04-24')!;
  expect(+dst.to-+dst.from).toBe(23*3600000);
  expect(invoiceCorrectionAuditSql).toContain('TenantId=@tenantId AND BranchId=@branchId');
  expect(invoiceCorrectionAuditSql).not.toMatch(/OldData|NewData|\bReason\b|ClientID|\bNotes\b/);
});
it('does not infer a safe replacement or refund from similar figures',()=>{
  expect(invoiceCorrectionRisk({disposition:'edit',originalCashTotal:900,resultCashTotal:900})).toBe('MEDIUM');
  expect(invoiceCorrectionRisk({disposition:'refund',reasonCode:'refund_confirmed',originalCashTotal:900,resultCashTotal:0})).toBe('MEDIUM');
  expect(invoiceCorrectionRisk({disposition:'refund',reasonCode:'refund_confirmed',originalCashTotal:900,resultCashTotal:0,reversalVerified:true})).toBe('SAFE');
  expect(invoiceCorrectionRisk({disposition:'cancel',originalCashTotal:900,resultCashTotal:900})).toBe('DANGER');
});
