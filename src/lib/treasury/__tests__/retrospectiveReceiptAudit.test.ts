import { expect, it } from 'vitest';
import { buildReceiptAudit, type ReceiptAuditInput } from '../retrospectiveReceiptAudit';
import { receiptAuditCsv } from '../retrospectiveReceiptAuditCsv';

const baseline: ReceiptAuditInput = {
  id: 1, receiptDate: '2026-12-21', businessDate: '2026-12-20', categoryId: 12, methodId: 2,
  amount: 10, scopedCategory: 1, recordedInvoiceType: 'ايرادات',
  deductionOffsetCandidate: 0, legacyPayrollMirror: 0, mappedEmployeeReceipt: 0, employeeReceiptCandidate: 0,
  possibleOperationalSettlement: 0, possiblePaymentTransfer: 0, proofKind: null, transferPeerId: null,
  ledgerId: null, settlementId: null, scopeCount: 4, scopeTotal: 40, snapshotTime: '2026-12-22T00:00:00Z',
};
it('retains gross and one incoming row per transfer, leaves old deductions and ambiguous hints in review', () => {
  const input: ReceiptAuditInput[] = [
    { ...baseline, transferPeerId: 101 },
    { ...baseline, id: 2, deductionOffsetCandidate: 1, proofKind: 'other-business-income' },
    { ...baseline, id: 3, employeeReceiptCandidate: 1, possibleOperationalSettlement: 1 },
    { ...baseline, id: 4, proofKind: 'employee-tips', ledgerId: 250 },
  ];
  const result = buildReceiptAudit(input)!;
  expect(result.totalCents).toBe(4000);
  expect(result.totals).toEqual({ verified: { count: 2, cents: 2000 }, review: { count: 2, cents: 2000 }, unchanged: { count: 0, cents: 0 } });
  expect(result.rows.map(row => [row.treatment, row.evidence])).toEqual([
    ['internal-payment-transfer', { id: 101, kind: 'cash-peer' }],
    ['deduction-offset-review', null], ['transfer-review', null], ['employee-tips', { id: 250, kind: 'ledger-credit' }],
  ]);
  expect(buildReceiptAudit(input.slice(1))).toBeNull();
  expect(buildReceiptAudit([...input.slice(0,3), input[0]])).toBeNull();
  expect(buildReceiptAudit(input.map(row => ({ ...row, scopeTotal: 41 })))).toBeNull();
});
it('without a durable ledger ID cannot verify the tip; export uses only redacted fields and quotes code text', () => {
  const raw = { ...baseline, scopeCount: 1, scopeTotal: 10, proofKind: 'employee-tips', employeeName: 'Do Not Export' };
  const report = buildReceiptAudit([raw])!;
  expect(report.rows[0]).toMatchObject({ status: 'review', treatment: 'unresolved-review' });
  const csv = receiptAuditCsv({
    branchId: 7, policy: '=injection', classifiedProfitEnabled: false, snapshotTime: '2026-12-22T00:00:00Z',
    scope: { dateFrom: '2026-12-01', dateTo: '2026-12-21', newDay: null, cashierFilterApplied: true, shiftMoveId: null, method: null },
    rows: report.rows,
  });
  expect(csv.startsWith('\uFEFF')).toBe(true);
  expect(csv).toContain('"\'=injection"');
  expect(csv).toContain('مفعّل');
  expect(csv).not.toContain('Do Not Export');
  const leaked = receiptAuditCsv({
    branchId: 7, policy: 'v1', classifiedProfitEnabled: false, snapshotTime: '2026-12-22T00:00:00Z',
    scope: { ...({ userId: 872145 } as object), dateFrom: null, dateTo: null, newDay: '2026-12-21',
      cashierFilterApplied: true, shiftMoveId: null, method: null }, rows: report.rows,
  });
  expect(leaked).not.toContain('872145');
});
