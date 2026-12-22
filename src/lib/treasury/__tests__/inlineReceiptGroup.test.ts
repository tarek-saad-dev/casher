import { expect, it } from 'vitest';
import type { ReceiptAuditRow } from '../retrospectiveReceiptAudit';
import { projectInlineReceiptGroup } from '../inlineReceiptGroup';

const employee: ReceiptAuditRow = {
  id: 1, date: '2026-12-21', businessDate: '2026-12-21', categoryId: 5, methodId: 2,
  amountCents: 100, recordedBucket: 'coded-category', recordedCode: 'income', treatment: 'employee-funding',
  status: 'verified', evidence: { kind: 'ledger-credit', id: 23 },
};

it('projects one page with no names, unrelated categories or raw ledger metadata', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ ...employee, id: i + 1, name: 'never serialize', ledgerId: 22 }));
  const page = projectInlineReceiptGroup(rows, 'employee', 10);
  expect(page.rows.map(row => row.id)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  expect(page.count).toBe(25);
  expect(JSON.stringify(page)).not.toMatch(/never serialize|ledgerId/);
});

it('includes origin-linked items in review only and not verified cash or employee', () => {
  const row = { ...employee, treatment: 'transfer-review', status: 'review', evidence: null } satisfies ReceiptAuditRow;
  const origins = new Map([[1, 14]]);
  expect(projectInlineReceiptGroup([row], 'cash', 0, origins).count).toBe(0);
  expect(projectInlineReceiptGroup([row], 'employee', 0, origins).count).toBe(0);
  expect(projectInlineReceiptGroup([row], 'review', 0, origins).rows).toMatchObject([
    { recordedSettlementRef: 14, canCheckParty: true, amountCents: 100 },
  ]);
});

it('separates only verified settlements into their own lazy list, without changing cash totals', () => {
  const row = { ...employee, treatment: 'employee-cash-settlements', evidence: { kind: 'settlement', id: 55 } } satisfies ReceiptAuditRow;
  expect(projectInlineReceiptGroup([row], 'settlement', 0).rows).toMatchObject([{ id: 1, amountCents: 100, canCheckParty: true }]);
  expect(projectInlineReceiptGroup([row], 'cash', 0).rows).toHaveLength(0);
  expect(projectInlineReceiptGroup([{ ...row, status: 'review' }], 'settlement', 0).rows).toHaveLength(0);
});

it('keeps settled employees separate whether proved internal tender pairs are excluded or retained', () => {
  const rows: ReceiptAuditRow[] = [
    { ...employee, id: 1, treatment: 'employee-cash-settlements', evidence: { kind: 'settlement', id: 55 } },
    { ...employee, id: 2, treatment: 'internal-payment-transfer', evidence: { kind: 'cash-peer', id: 9 } },
    { ...employee, id: 3, treatment: 'store-non-revenue-cash-in', evidence: null },
  ];
  const origins = new Map<number, number>();
  expect(projectInlineReceiptGroup(rows, 'cash', 0, origins).rows.map(row => row.id)).toEqual([2, 3]);
  expect(projectInlineReceiptGroup(rows, 'cash', 0, origins, true).rows.map(row => row.id)).toEqual([3]);
  expect(projectInlineReceiptGroup(rows, 'settlement', 0, origins, true).rows.map(row => row.id)).toEqual([1]);
});
