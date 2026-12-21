// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { receiptProvenanceCsv } from '@/lib/treasury/receiptProvenanceCsv';
import { buildProvenance } from '@/lib/treasury/receiptProvenance';
import { BranchReceiptAudit } from '../ReceiptAuditView';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('loads the linked day only, then clears its filters before an explicit date search', async () => {
  const fetcher = vi.fn(async (_url: string) => Response.json({
    branchId: 7, snapshotTime: '2026-12-22T00:00:00Z', policy: 'retrospective-v1',
    count: 1, totalCents: 100, classifiedProfitEnabled: false, capabilities: { hasLedger: true, hasSettlement: true },
    totals: { verified: { cents: 0, count: 0 }, unchanged: { cents: 0, count: 0 }, review: { cents: 100, count: 1 } },
    rows: [{ id: 19, date: '2026-12-21', categoryId: 3, recordedBucket: 'coded-category', treatment: 'deduction-offset-review',
      status: 'review', amountCents: 100, evidence: null }],
  }));
  vi.stubGlobal('fetch', fetcher);
  render(<BranchReceiptAudit branchId={7} branchName="Gleem" query="newDay=2026-12-21&shiftMoveId=9" />);
  expect(await screen.findByText(/معادلة تحتاج مراجعة/)).toBeTruthy();
  const first = new URL(fetcher.mock.calls[0][0], 'https://example.com').searchParams;
  expect(first.get('newDay')).toBe('2026-12-21');
  expect(first.get('dateTo')).toBeNull();
  fireEvent.change(screen.getByLabelText('من'), { target: { value: '2026-12-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'عرض الفترة' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  const second = new URL(fetcher.mock.calls[1][0], 'https://example.com').searchParams;
  expect(second.get('dateFrom')).toBe('2026-12-01');
  expect(second.get('dateTo')).toBe('2026-12-21');
  expect(second.get('newDay')).toBeNull();
  expect(second.get('shiftMoveId')).toBeNull();
});

it('requests all displayed review rows in one exact trace batch', async () => {
  const fetcher = vi.fn(async (url: string) => Response.json(url.includes('traceIds=') ? {
    branchId: 7, provenance: [{ id: 19, available: true, canonicalCategory: 'معادلة', deductionCandidate: { count: 1, reciprocalCandidateId: 12 }, settlementHeader: { kind: 'employee-settlement-header', referenceId: 15, scope: 'origin-only' } }],
  } : {
    branchId: 7, snapshotTime: '2026-12-22T00:00:00Z', policy: 'retrospective-v1', count: 1, totalCents: 100,
    classifiedProfitEnabled: false, capabilities: { hasLedger: true, hasSettlement: true },
    totals: { verified: { cents: 0, count: 0 }, unchanged: { cents: 0, count: 0 }, review: { cents: 100, count: 1 } },
    rows: [{ id: 19, date: '2026-12-21', categoryId: 3, recordedBucket: 'coded-category',
      treatment: 'deduction-offset-review', status: 'review', amountCents: 100, evidence: null }],
  }));
  vi.stubGlobal('fetch', fetcher);
  render(<BranchReceiptAudit branchId={7} branchName="Gleem" query="dateFrom=2026-12-01&dateTo=2026-12-21" />);
  fireEvent.click(await screen.findByRole('button', { name: /تتبّع كل حركات المراجعة/ }));
  expect(await screen.findByText(/مرشّح غير مثبت #12/)).toBeTruthy();
  expect(fetcher.mock.calls[1][0]).toContain('traceIds=19');
  expect(await screen.findByText(/مصدر التحويل مثبت: تسوية #15.*التصنيف المالي ما زال للمراجعة/)).toBeTruthy();
});

it('lets a manager trace a scope-bound subset when there are over 20 review rows', async () => {
  const fetcher = vi.fn(async (url: string) => Response.json(url.includes('traceIds=') ? {
    branchId: 7, provenance: [{ id: 3, available: true }, { id: 5, available: true }],
  } : {
    branchId: 7, snapshotTime: '2026-12-22T00:00:00Z', policy: 'retrospective-v1', count: 21, totalCents: 2100,
    classifiedProfitEnabled: false, capabilities: { hasLedger: true, hasSettlement: true },
    totals: { verified: { cents: 0, count: 0 }, unchanged: { cents: 0, count: 0 }, review: { cents: 2100, count: 21 } },
    rows: Array.from({ length: 21 }, (_, i) => ({ id: i + 1, date: '2026-12-21', categoryId: 3,
      recordedBucket: 'coded-category', treatment: 'deduction-offset-review', status: 'review', amountCents: 100, evidence: null })),
  }));
  vi.stubGlobal('fetch', fetcher);
  render(<BranchReceiptAudit branchId={7} branchName="Gleem" query="dateFrom=2026-12-01&dateTo=2026-12-21" />);
  const input = await screen.findByLabelText(/أرقام حركات المراجعة/);
  fireEvent.change(input, { target: { value: '3, 99' } });
  fireEvent.click(screen.getByRole('button', { name: 'تتبّع الحركات المحددة' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.change(input, { target: { value: '3، 5' } });
  fireEvent.click(screen.getByRole('button', { name: 'تتبّع الحركات المحددة' }));
  await screen.findByRole('heading', { name: 'مراجع المصدر' });
  const scope = new URL(fetcher.mock.calls[1][0], 'http://localhost').searchParams;
  expect(scope.get('traceIds')).toBe('3,5');
  expect(scope.get('dateFrom')).toBe('2026-12-01');
  expect(scope.get('dateTo')).toBe('2026-12-21');
});

it('appends only the authorized settlement header reference and origin-only scope to the existing trace CSV columns', () => {
  const records = [{ id: 19, SettlementHeaderId: 15 }, { id: 20 }];
  const trace = buildProvenance([19, 20], records);
  const csv = receiptProvenanceCsv(trace, 7, new URLSearchParams('dateFrom=2026-12-01&userId=91827'));
  const [header, matched, unmatched] = csv.split('\r\n');
  expect(header).toContain('تم فحص اليومية,رقم مرجع التسوية المثبت,نطاق إثبات التسوية (المصدر فقط)');
  expect(matched).toMatch(/,"15","origin-only"$/);
  expect(unmatched).toMatch(/,"",""$/);
  expect(csv).not.toContain('91827');
});
