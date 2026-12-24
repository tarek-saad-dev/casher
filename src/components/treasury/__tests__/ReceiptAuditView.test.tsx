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

it('only an allowed audit screen shows a click-only lookup on a proved tip', async () => {
  const request = vi.fn(async (url: string) => Response.json(url.includes('receipt-party') ? {
    kind: 'proven', branchId: 7, receiptId: 19,
    rows: [{ reference: '#19', amount: 1, party: { role: 'beneficiary', displayName: 'مستفيد تجريبي' } }],
  } : {
    branchId: 7, snapshotTime: '2026-12-22T00:00:00Z', policy: 'test', count: 1, totalCents: 100,
    capabilities: { hasLedger: true, hasSettlement: true },
    totals: { verified: { cents: 100, count: 1 }, review: { cents: 0, count: 0 }, unchanged: { cents: 0, count: 0 } },
    rows: [{ id: 19, date: '2026-12-21', methodId: 3, categoryId: 3, recordedBucket: 'coded-category',
      treatment: 'employee-tips', status: 'verified', amountCents: 100, evidence: { kind: 'ledger-credit', id: 55 } }],
  }));
  vi.stubGlobal('fetch', request);
  const props = { branchId: 7, branchName: 'اختبار', query: 'dateFrom=2026-12-01&dateTo=2026-12-21' };
  const view = render(<BranchReceiptAudit {...props} />);
  await screen.findByText('#19 · 2026-12-21');
  expect(screen.queryByRole('button', { name: 'عرض الطرف المثبت' })).toBeNull();
  view.rerender(<BranchReceiptAudit {...props} showTipDetail />);
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'عرض الطرف المثبت' }));
  expect(await screen.findByText('مستفيد تجريبي')).toBeDefined();
  expect(request.mock.calls[1][0]).toContain('receiptId=19');
});

it('shows opt-in split evidence only as a candidate for the selected receipts, clears it when scope changes', async () => {
  const fetcher = vi.fn(async (url: string) => Response.json(url.includes('traceIds=') ? {
    branchId: 7, provenance: [{id:19,available:true}],
    splitDiagnostic: {status:'candidate-only', automaticExclusion:false, rows:[
      {receiptId:19,candidateInvoiceId:123,amount:820,invoiceTotal:920,allocationTotal:920,selectedMethodTotal:820,
       headerCount:1,allocationCount:2,selectedMethodCount:1,saleReceiptCount:1,saleReceiptId:1,incomingCount:1,outgoingCount:1,oppositeCandidateId:3,reversalCount:0},
      {receiptId:98,candidateInvoiceId:999,amount:999},
    ]},
  } : {
    branchId: 7, snapshotTime: '2026-12-22T00:00:00Z', policy: 'retrospective-v1', count: 1, totalCents: 82000,
    classifiedProfitEnabled: false, capabilities: {hasLedger:true,hasSettlement:true},
    totals: {verified:{cents:0,count:0},unchanged:{cents:0,count:0},review:{cents:82000,count:1}},
    rows: [{id:19,date:'2026-12-18',categoryId:3,recordedBucket:'coded-category',treatment:'deduction-offset-review',status:'review',amountCents:82000,evidence:null}],
  }));
  vi.stubGlobal('fetch',fetcher);
  render(<BranchReceiptAudit branchId={7} branchName="Gleem" query="dateFrom=2026-12-01&dateTo=2026-12-21" />);
  fireEvent.click(await screen.findByRole('button',{name:/تتبّع كل حركات المراجعة/}));
  expect(await screen.findByRole('heading',{name:'مراجعة توزيع دفعات الفواتير'})).toBeTruthy();
  expect(fetcher.mock.calls[0][0]).not.toContain('splitPreview');
  expect(fetcher.mock.calls[1][0]).toContain('splitPreview=1');
  expect(screen.getByText(/فاتورة مرشحة #123/)).toBeTruthy();
  expect(screen.queryByText(/فاتورة مرشحة #999/)).toBeNull();
  expect(screen.getByText(/لا يستبعد أي حركة تلقائياً/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('من'),{target:{value:'2026-12-02'}});
  fireEvent.click(screen.getByRole('button',{name:'عرض الفترة'}));
  await waitFor(()=>expect(screen.queryByRole('heading',{name:'مراجعة توزيع دفعات الفواتير'})).toBeNull());
});
