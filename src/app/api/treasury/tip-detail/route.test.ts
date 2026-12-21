import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ cashier: false, hr: true, grants: true, proofRows: 1, caps: true,
  reads: [] as { sql: string; bindings: Record<string, unknown> }[],
  tenantId: '00000000-0000-4000-8000-000000000001' }));
vi.mock('@/lib/api-auth', () => ({
  isAuthResult: (x: { ok?: boolean }) => x.ok === true,
  requirePageAccess: async (path: string) => path === '/admin/hr' && !f.hr ? new NextResponse(null, { status: 403 })
    : { ok: true, userId: 1, activeBranchId: 4, tenantId: f.tenantId, roles: [f.cashier ? 'cashier' : 'manager'] },
}));
vi.mock('@/lib/branch', () => ({ requireActiveBranchContext: async () => ({ branchId: 4, canViewReports: true }),
  isActiveBranchContext: () => true }));
vi.mock('@/lib/branch/repository', () => ({ listUserValidBranchAccess: async () => [{ branchId: 4, canViewReports: f.grants }] }));
vi.mock('@/platform/masterData/tenantScope', () => ({ tenantIdForBranchContext: async () => f.tenantId }));
vi.mock('@/lib/db', () => ({ sql: { UniqueIdentifier: 'uuid', Int: 'int', BigInt: 'bigint', Date: 'date' },
  getPool: async () => ({ request: () => {
    const bindings: Record<string, unknown> = {};
    const cmd = { input: (n: string, _t: string, v: unknown) => { bindings[n] = v; return cmd; },
      query: async (sql: string) => {
        f.reads.push({ sql, bindings });
        const recordset = sql.includes('AS hasReversal') ? [{ hasReversal: f.caps ? 1 : 0 }]
          : sql.includes('AS hasLedger') ? [{ hasLedger: 1 }]
          : sql.includes('AS amount FROM') ? [{ amount: 75.5 }]
          : sql.includes('AS ledgerId') ? Array.from({ length: f.proofRows }, (_, i) => ({ employeeId: 8, ledgerId: 9 + i }))
          : [{ employeeId: 8, tenantId: f.tenantId, displayName: 'مستفيد تجريبي' }];
        return { recordset };
      } };
    return cmd;
  } }) }));
import { GET } from './route';
const request = (branch = '4', more = '') => new NextRequest('http://local/api/treasury/tip-detail?expectedBranchId=' + branch
  + '&receiptId=123&paymentMethodKey=7&dateFrom=2026-12-01&dateTo=2026-12-21' + more);
beforeEach(() => { f.cashier = false; f.hr = true; f.grants = true; f.proofRows = 1; f.caps = true; f.reads.length = 0; });

it('discloses only exact authorized beneficiary, not identity IDs or cacheable data', async () => {
  const r = await GET(request());
  expect(r.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await r.json()).toEqual({ kind: 'proven', branchId: 4, receiptId: 123, rows: [{
    reference: '#123', amount: 75.5, party: { role: 'beneficiary', displayName: 'مستفيد تجريبي' },
  }] });
  expect(f.reads.find(x => x.sql.includes('AS ledgerId'))?.bindings).toMatchObject({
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
