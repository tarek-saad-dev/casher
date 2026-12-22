import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ cashier: false, hr: true, grants: true, proofRows: 1, caps: true, treatment: 'employee-tips', fullSettlement: true, sourceGrant: true, originOnly: false, bookedLedger: false,
  reads: [] as { sql: string; bindings: Record<string, unknown> }[],
  tenantId: 'abc00000-0000-4000-8000-000000000001', employeeTenantMismatch: false }));
vi.mock('@/lib/api-auth', () => ({
  isAuthResult: (x: { ok?: boolean }) => x.ok === true,
  requirePageAccess: async (path: string) => path === '/admin/hr' && !f.hr ? new NextResponse(null, { status: 403 })
    : { ok: true, userId: 1, activeBranchId: 4, tenantId: f.tenantId, roles: [f.cashier ? 'cashier' : 'manager'] },
}));
vi.mock('@/lib/branch', () => ({ requireActiveBranchContext: async () => ({ branchId: 4, canViewReports: true }),
  isActiveBranchContext: () => true }));
vi.mock('@/lib/branch/repository', () => ({ listUserValidBranchAccess: async () => [{ branchId: 4, branchName: 'فرع وجهة تجريبي', canViewReports: f.grants }, { branchId: 2, branchName: 'فرع مصدر تجريبي', canViewReports: f.sourceGrant }] }));
vi.mock('@/platform/masterData/tenantScope', () => ({ tenantIdForBranchContext: async () => f.tenantId }));
vi.mock('@/lib/db', () => ({ sql: { UniqueIdentifier: 'uuid', Int: 'int', BigInt: 'bigint', Date: 'date' },
  getPool: async () => ({ request: () => {
    const bindings: Record<string, unknown> = {};
    const cmd = { input: (n: string, _t: string, v: unknown) => { bindings[n] = v; return cmd; },
      query: async (sql: string) => {
        f.reads.push({ sql, bindings });
        const recordset = sql.includes('AS hasReversal') ? [{ hasReversal: f.caps ? 1 : 0 }]
          : sql.includes('AS hasLedger') ? [{ hasLedger: 1, hasSettlement: 1 }]
          : sql.includes('AS scopeCount') ? [{ id: 123, receiptDate: '2026-12-21', amount: 75.5,
            scopeCount: 1, scopeTotal: 75.5, proofKind: f.treatment, recordedInvoiceType: 'ايرادات',
            ledgerId: 9, settlementId: '55', scopedCategory: true,
            ...(f.originOnly ? { proofKind: null, possibleOperationalSettlement: true, SettlementHeaderId: 55 } : {}) }]
          : sql.includes('outgoing.ID AS sourceLedgerId') ? f.bookedLedger ? [{ employeeId: 8, settlementId: 55, sourceBranchId: 2, sourceLedgerId: 60, destLedgerId: 61 }] : []
          : sql.includes('AS destLedgerId') ? f.fullSettlement ? [{ employeeId: 8, settlementId: '55', sourceBranchId: 2,
            sourceCashId: 40, sourceLedgerId: 60, destLedgerId: 61 }] : []
          : sql.includes('AS sourceBranchId') ? [{ sourceBranchId: 2 }]
          : sql.includes('AS ledgerId') ? Array.from({ length: f.proofRows }, (_, i) => ({ employeeId: 8, ledgerId: 9 + i }))
          : [{ employeeId: 8, tenantId: f.employeeTenantMismatch ? 'abd00000-0000-4000-8000-000000000001' : f.tenantId.toUpperCase(), displayName: 'مستفيد تجريبي' }];
        return { recordset };
      } };
    return cmd;
  } }) }));
import { GET } from './route';
import { GET as readInlineGroup } from '../receipt-audit/route';
const request = (branch = '4', more = '') => new NextRequest('http://local/api/treasury/receipt-party?expectedBranchId=' + branch
  + '&receiptId=123&paymentMethodKey=7&dateFrom=2026-12-01&dateTo=2026-12-21' + more);
beforeEach(() => { f.cashier = false; f.hr = true; f.grants = true; f.proofRows = 1; f.caps = true; f.treatment = 'employee-tips'; f.fullSettlement = true; f.sourceGrant = true; f.originOnly = false; f.bookedLedger = false; f.employeeTenantMismatch = false; f.reads.length = 0; });

it('discloses only exact authorized beneficiary, not identity IDs or cacheable data', async () => {
  const r = await GET(request());
  expect(r.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await r.json()).toEqual({ kind: 'proven', branchId: 4, receiptId: 123, rows: [{
    reference: '#123', amount: 75.5, party: { role: 'beneficiary', displayName: 'مستفيد تجريبي' },
  }] });
  expect(f.reads.find(x => x.sql.includes('AS ledgerId') && 'receiptCents' in x.bindings)?.bindings).toMatchObject({
    branchId: 4, receiptId: 123, receiptCents: 7550, methodId: 7, tenantId: f.tenantId,
    dateFrom: '2026-12-01', dateTo: '2026-12-21',
  });
});

it('denies cashier, absent HR, absent grant, stale branch and duplicate parameter before ledger/name reads', async () => {
  for (const deny of [() => { f.cashier = true; return request(); }, () => { f.hr = false; return request(); },
    () => { f.grants = false; return request(); }, () => request('5'), () => request('4', '&receiptId=124')]) {
    f.cashier = false; f.hr = true; f.grants = true;
    const r = await GET(deny());
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ kind: 'denied' });
  }
  expect(f.reads).toHaveLength(0);
});

it('never queries employee records if proof is absent, ambiguous, or live schema is missing', async () => {
  for (const proofRows of [0, 2]) {
    f.proofRows = proofRows;
    expect(await (await GET(request())).json()).toEqual({ kind: 'unproved' });
  }
  f.caps = false;
  expect(await (await GET(request())).json()).toEqual({ kind: 'unproved' });
  expect(f.reads.some(x => x.sql.includes('EmpName'))).toBe(false);
});


it('discloses a proved funding payer without attributing the money as their beneficiary', async () => {
  f.treatment = 'employee-funding';
  const r = await GET(request());
  expect((await r.json()).rows[0].party).toEqual({ role: 'payer', displayName: 'مستفيد تجريبي' });
  expect(f.reads.some(x => x.sql.includes("ledger.EntryReason = N'employee_funding'") && 'receiptCents' in x.bindings)).toBe(true);
});

it('discloses settlement parties only after both signed report grants and full same-source proof', async () => {
  f.treatment = 'employee-cash-settlements';
  const r = await GET(request());
  expect((await r.json()).rows[0]).toMatchObject({
    party: { role: 'beneficiary', displayName: 'مستفيد تجريبي' },
    route: { from: 'فرع مصدر تجريبي', to: 'فرع وجهة تجريبي' },
  });
  expect(f.reads.find(x => x.sql.includes('AS destLedgerId'))?.bindings).toMatchObject({ sourceBranchId: 2, branchId: 4 });

  f.reads.length = 0; f.sourceGrant = false;
  expect(await (await GET(request())).json()).toEqual({ kind: 'unproved' });
  expect(f.reads.some(x => x.sql.includes('AS destLedgerId') || x.sql.includes('EmpName'))).toBe(false);
  f.reads.length = 0; f.sourceGrant = true; f.fullSettlement = false;
  expect(await (await GET(request())).json()).toEqual({ kind: 'unproved' });
  expect(f.reads.some(x => x.sql.includes('EmpName'))).toBe(false);
  expect((await GET(request('4', '&sourceBranchId=2'))).status).toBe(403);
});


it('keeps header-only anonymous and returns recorded beneficiary under review only after exact bilateral ledger proof', async () => {
  f.originOnly = true;
  expect(await (await GET(request())).json()).toEqual({ kind: 'unproved' });
  expect(f.reads.some(query => query.sql.includes('EmpName'))).toBe(false);
  f.bookedLedger = true;
  const response = await GET(request());
  expect((await response.json()).rows[0]).toMatchObject({
    financialClassification: 'under-review',
    party: { role: 'beneficiary', displayName: 'مستفيد تجريبي' },
    route: { from: 'فرع مصدر تجريبي', to: 'فرع وجهة تجريبي' },
  });
  expect(f.reads.find(query => query.sql.includes('outgoing.ID AS sourceLedgerId'))?.bindings).toMatchObject({
    settlementId: 55, receiptId: 123, sourceBranchId: 2, branchId: 4, receiptCents: 7550,
  });
  f.sourceGrant = false;
  const denied = await GET(request());
  expect(await denied.json()).toEqual({ kind: 'unproved' });
});


it('serves a bounded name-free review group and confirms it for the cash navigation, only in signed scope', async () => {
  f.originOnly = true;
  const query = 'http://local/api/treasury/receipt-audit?expectedBranchId=4&dateFrom=2026-12-01&dateTo=2026-12-21&inlineOffset=0&inlineGroup=';
  const review = await readInlineGroup(new NextRequest(query + 'review'));
  expect(review.headers.get('cache-control')).toBe('private, no-store');
  expect(await review.json()).toMatchObject({ branchId: 4, count: 1, rows: [{
    id: 123, amountCents: 7550, recordedSettlementRef: 55, canCheckParty: true,
  }] });
  const cash = await readInlineGroup(new NextRequest(query + 'cash'));
  expect(await cash.json()).toMatchObject({ branchId: 4, count: 0, rows: [], hasReviewSettlements: true });
  expect(f.reads.some(x => x.sql.includes('EmpName') || x.sql.includes('outgoing.ID AS sourceLedgerId'))).toBe(false);

  f.reads.length = 0;
  expect((await readInlineGroup(new NextRequest(query + 'review&traceIds=123'))).status).toBe(400);
  expect((await readInlineGroup(new NextRequest(query.replace('expectedBranchId=4', 'expectedBranchId=9') + 'cash'))).status).toBe(409);
  f.cashier = true;
  expect((await readInlineGroup(new NextRequest(query + 'review'))).status).toBe(403);
  expect(f.reads).toHaveLength(0);
});


it('never projects a name from a different valid database UUID', async () => {
  f.employeeTenantMismatch = true;
  const res = await GET(request());
  expect(await res.json()).toEqual({ kind: 'unproved' });
});
