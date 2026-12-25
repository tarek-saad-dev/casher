import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(), branch: vi.fn(), pool: vi.fn(), input: vi.fn(), query: vi.fn(),
}));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: mocks.authorize,
  isAuthResult: (value: unknown) => !(value instanceof Response),
}));
vi.mock('@/lib/branch', () => ({
  resolveReportBranchScope: mocks.branch,
  isReportBranchScope: (value: unknown) => !(value instanceof Response),
}));
vi.mock('@/lib/db', () => ({
  getPool: mocks.pool,
  sql: { Int: 'int', Date: 'date', UniqueIdentifier: 'guid' },
}));

import { GET } from './route';
import { separatedProductInvoiceSql } from '@/lib/reports/companyInvoiceScope';

const req = (query = 'year=2026&month=12') =>
  new NextRequest('http://localhost/api/reports/monthly/products?' + query);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorize.mockResolvedValue({ userId: 10 });
  mocks.branch.mockResolvedValue({ mode: 'single', branchId: 4, branchName: 'Gleem' });
  const request = { input: mocks.input, query: mocks.query };
  mocks.input.mockReturnValue(request);
  mocks.pool.mockResolvedValue({ request: () => request });
  mocks.query.mockResolvedValue({ recordsets: [
    [{ invoiceCount: 2, total: 1000 }],
    [{ invoiceId: 11, invoiceDate: '2026-12-31', amount: 800 },
      { invoiceId: 9, invoiceDate: '2026-12-01', amount: 200 }],
    [{ ambiguousInvoiceCount: 0, unresolvedLineCount: 0, units: 4.5 }],
    [{ productId: 7, productName: 'Shampoo', units: 4.5, staffName: 'must not serialize' }],
  ] });
});

describe('monthly product invoices API', () => {
  it('uses the monthly report permission and denies before branch or database lookup', async () => {
    mocks.authorize.mockResolvedValueOnce(NextResponse.json({}, { status: 403 }));
    expect((await GET(req())).status).toBe(403);
    expect(mocks.authorize).toHaveBeenCalledWith('/reports/monthly');
    expect(mocks.branch).not.toHaveBeenCalled();
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('only reads the viewer’s active permitted branch and the exact excluded cohort', async () => {
    const response = await GET(req('year=2026&month=12&page=2&scope=all&branchId=999'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.branch).toHaveBeenCalledWith({
      requestedBranchId: null, requestedAllBranches: false, allowAllBranchesIfPermitted: false,
    });
    expect(mocks.input).toHaveBeenCalledWith('branchId', 'int', 4);
    expect(mocks.input).toHaveBeenCalledWith('offset', 'int', 50);
    expect(mocks.input).toHaveBeenCalledWith('endDate', 'date', '2026-12-31');
    expect(mocks.query.mock.calls[0][0]).toContain(separatedProductInvoiceSql());
    expect(mocks.query.mock.calls[0][0]).toContain('DATEADD(day, 1, @endDate)');
    const json = await response.json();
    expect(json).toMatchObject({ invoiceCount: 2, total: 1000, page: 2, pageSize: 50 });
    expect(json.dashboard).toEqual({
      quantities: { status: 'verified', units: 4.5, ranking: [{ productId: 7, productName: 'Shampoo', units: 4.5 }] },
      target: { status: 'unavailable', reason: 'immutable-evidence-not-connected' },
    });
    expect(JSON.stringify(json)).not.toContain('staffName');
  });
  it('does not return stale branch data when session and page disagree', async () => {
    expect((await GET(req('year=2026&month=12&expectedBranchId=5'))).status).toBe(409);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('preserves invoices without presenting duplicate, incomplete, or missing quantity evidence', async () => {
    for (const detail of [undefined, [{ ambiguousInvoiceCount: 1, unresolvedLineCount: 0, units: 9 }],
      [{ ambiguousInvoiceCount: 0, unresolvedLineCount: 1, units: 9 }]]) {
      mocks.query.mockResolvedValueOnce({ recordsets: [
        [{ invoiceCount: 1, total: 250 }], [{ invoiceId: 101, invoiceDate: '2026-12-31', amount: 250 }],
        detail, [{ productId: 7, productName: 'do not show', units: 9 }],
      ] });
      const result = await (await GET(req())).json();
      expect(result.total).toBe(250);
      expect(result.invoices[0].invoiceId).toBe(101);
      expect(result.dashboard.quantities).toEqual({ status: 'unavailable' });
      expect(result.dashboard.target.status).toBe('unavailable');
    }
  });
  it('rejects invalid periods before running SQL', async () => {
    expect((await GET(req('year=2026&month=13'))).status).toBe(400);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
});

describe('default-off immutable product seller and payout projection', () => {
  const actor = { userId: 10, tenantId: '550e8400-e29b-41d4-a716-446655440000', activeBranchId: 4 };
  const request = req('year=2026&month=12&expectedBranchId=4');
  const base = { recordsets: [[{ invoiceCount: 2, total: 1000 }], [{ invoiceId: 99 }]] };
  const exact = [[{ cohortCount: 2, cohortNetMinor: 100000 }],
    [{ sellerName: 'Test seller', invoiceCount: 1, netMinor: '50000', earnedMinor: '10000', hidden: 'never expose' }]];
  beforeEach(() => {
    mocks.authorize.mockResolvedValue(actor);
    vi.stubEnv('PRODUCT_TARGET_RELEASE_MODE','approved');
    vi.stubEnv('PRODUCT_TARGET_RELEASE_SCOPES_JSON',JSON.stringify([{tenantId:actor.tenantId,branchId:4}]));
    vi.stubEnv('PRODUCT_TARGET_DASHBOARD_READ_ENABLED', 'true');
    vi.stubEnv('PRODUCT_TARGET_DASHBOARD_ALLOCATIONS_ENABLED', 'true');
    mocks.query.mockResolvedValueOnce(base);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('does not activate the private product target dashboard for a different scope', async()=>{
    vi.stubEnv('PRODUCT_TARGET_RELEASE_SCOPES_JSON',JSON.stringify([{tenantId:actor.tenantId,branchId:9}]));
    const value=await (await GET(request)).json();expect(value.dashboard.target.status).toBe('unavailable');
    expect(mocks.query).toHaveBeenCalledTimes(1);expect(mocks.authorize).not.toHaveBeenCalledWith('/admin/hr');
  });
  it('does not read names without the matching HR and current branch grants', async () => {
    mocks.authorize.mockResolvedValueOnce(actor).mockResolvedValueOnce({ ...actor, activeBranchId: 9 });
    const value = await (await GET(request)).json();
    expect(value.dashboard.target.status).toBe('unavailable');
    expect(mocks.authorize).toHaveBeenCalledWith('/admin/hr');
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it('shows a labeled partial seller/earned result plus exact allocated paid subtotal, never a fabricated outstanding', async () => {
    mocks.query.mockResolvedValueOnce({ recordsets: [...exact, [{ underReview: 0, paidMinor: '4000' }]] });
    const value = await (await GET(request)).json();
    expect(mocks.input).toHaveBeenCalledWith('tenantId', 'guid', actor.tenantId);
    expect(value.dashboard.target).toEqual({
      status: 'verified', verifiedInvoiceCount: 1, completeEarnedCoverage: false, earnedMinor: 10000,
      sellers: [{ sellerName: 'Test seller', earnedMinor: 10000 }], paid: { status: 'verified', paidMinor: 4000 },
    });
  });
  it('reports cost, negative profit and outstanding only with complete exact source and payout coverage',async()=>{
    mocks.query.mockResolvedValueOnce({recordsets:[exact[0],
      [{sellerName:'Test seller',invoiceCount:2,netMinor:'100000',earnedMinor:'20000',knownCostCount:2,cogsMinor:'90000'}],
      [{underReview:0,paidMinor:'4000'}]]});
    const value=await (await GET(request)).json();
    expect(value.dashboard.target).toMatchObject({completeEarnedCoverage:true,earnedMinor:20000,costMinor:90000,profitMinor:-10000,outstandingMinor:16000});
  });
  it('falls back to earned only when optional allocation schema is absent', async () => {
    mocks.query.mockRejectedValueOnce(new Error('missing test allocation schema'));
    mocks.query.mockResolvedValueOnce({ recordsets: exact });
    const value = await (await GET(request)).json();
    expect(value.invoices[0].invoiceId).toBe(99);
    expect(value.dashboard.target.paid).toEqual({ status: 'unavailable' });
    expect(mocks.query.mock.calls.at(-1)?.[0]).not.toContain('ProductTargetPayoutAllocation');
  });
  it('retains invoices and fails closed on contradictory/scope-changing totals', async () => {
    mocks.query.mockResolvedValueOnce({ recordsets: [[{ cohortCount: 1, cohortNetMinor: 100000 }], exact[1]] });
    const value = await (await GET(request)).json();
    expect(value.total).toBe(1000);
    expect(value.dashboard.target.status).toBe('unavailable');
  });
  it('reports an over-allocation event for review without a paid or outstanding total', async () => {
    mocks.query.mockResolvedValueOnce({ recordsets: [...exact, [{ underReview: 1, paidMinor: '15000' }]] });
    const value = await (await GET(request)).json();
    expect(value.dashboard.target.paid).toEqual({ status: 'review' });
    expect(value.dashboard.target).not.toHaveProperty('outstandingMinor');
  });
});
