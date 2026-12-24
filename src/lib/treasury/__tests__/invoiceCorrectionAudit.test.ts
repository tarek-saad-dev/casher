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
  expect(invoiceCorrectionAuditSql).toContain('e.TenantId=@tenantId AND e.BranchId=@branchId');
  expect(invoiceCorrectionAuditSql).toContain("e.InvoiceType=N'مبيعات'");
  expect(invoiceCorrectionAuditSql).toContain('COUNT_BIG(*) OVER () AS recordedCount');
  expect(invoiceCorrectionAuditSql).not.toMatch(/OldData|\bReason\b|ClientID|\bNotes\b|(?:SELECT|,)\s*(?:e\.)?NewData\s*(?:,|AS|FROM)/i);
});
it('does not infer a safe replacement or refund from similar figures',()=>{
  expect(invoiceCorrectionRisk({disposition:'edit',originalCashTotal:900,resultCashTotal:900})).toBe('MEDIUM');
  expect(invoiceCorrectionRisk({disposition:'refund',reasonCode:'refund_confirmed',originalCashTotal:900,resultCashTotal:0})).toBe('MEDIUM');
  expect(invoiceCorrectionRisk({disposition:'refund',reasonCode:'refund_confirmed',originalCashTotal:900,resultCashTotal:0,reversalVerified:true})).toBe('SAFE');
  expect(invoiceCorrectionRisk({disposition:'cancel',originalCashTotal:900,resultCashTotal:900})).toBe('DANGER');
});

it('versioned same-ID reissue is SAFE only with reconciled positive cash, exact adjacent version and stable ledger',()=>{
 const row={disposition:'reissue',reasonCode:'same_money_reissue',beforeTotal:800,afterTotal:800,originalCashTotal:800,resultCashTotal:800,reversalVerified:true,versionBefore:0,versionAfter:1,versionKnown:true,sameReceiptVerified:true,versionLedgerStable:true};
 expect(invoiceCorrectionRisk(row)).toBe('SAFE');
 expect(invoiceCorrectionRisk({...row,versionLedgerStable:false})).toBe('MEDIUM');
 expect(invoiceCorrectionRisk({...row,versionAfter:3})).toBe('DANGER');
 expect(invoiceCorrectionRisk({...row,resultCashTotal:0})).toBe('DANGER');
 expect(invoiceCorrectionRisk({...row,versionKnown:false})).toBe('DANGER');
});
