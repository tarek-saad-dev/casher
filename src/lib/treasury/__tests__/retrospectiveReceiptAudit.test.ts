import { createRequire } from 'node:module';
import { positiveDriverId } from '../positiveDriverId';
import { readRecordedSettlementBeneficiary } from '../scopedRecordedSettlementSql';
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

it('uses real Tedious BIGINT wire parsing for exact settlement IDs, not broad coercion', async () => {
  const require = createRequire(import.meta.url);
  const { readValue } = require('tedious/lib/value-parser') as { readValue(
    buffer: Buffer, offset: number, metadata: { type: { name: string } }, options: object,
  ): { value: unknown } };
  const wire = Buffer.alloc(8);
  wire.writeBigInt64LE(BigInt("15"));
  const decoded = readValue(wire, 0, { type: { name: 'BigInt' } }, {}).value;
  expect(decoded).toBe('15');
  const settlementId = decoded as string;
  const report = buildReceiptAudit([{ ...baseline, scopeCount: 1, scopeTotal: 10,
    proofKind: 'employee-cash-settlements', settlementId }]);
  expect(report?.rows[0]).toMatchObject({ status: 'verified', evidence: { kind: 'settlement', id: 15 } });
  expect(report?.totalCents).toBe(1000);
  for (const rejected of [' 15', '15\n', '015', '+15', '-15', '15.0', '1e2', '9007199254740992', '', 15.5, true, 0, null]) {
    expect(positiveDriverId(rejected)).toBeNull();
  }
  const scope = { tenantId: 'a', receiptId: 50, branchId: 2, amountCents: 1000 };
  const viewer = { tenantId: 'a', activeBranchId: 2, expectedBranchId: 2,
    treasuryReportAllowed: true, treasuryEvidenceAllowed: true, hrPageAllowed: true, reportGrantBranchIds: [1, 2] };
  const origin = { settlementId: 15, sourceBranchId: 1 };
  const names = new Map([[1, 'Synthetic source'], [2, 'Synthetic destination']]);
  const readProof = async () => [{ ...origin, settlementId, employeeId: 5, sourceLedgerId: 44, destLedgerId: 45 }];
  const readEmployee = async () => ({ tenantId: 'a', employeeId: 5, displayName: 'Synthetic employee' });
  const proof = await readRecordedSettlementBeneficiary(viewer, scope, origin, names, readProof, readEmployee);
  expect(proof?.financialClassification).toBe('under-review');
});
