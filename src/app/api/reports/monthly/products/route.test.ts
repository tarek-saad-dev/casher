import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  sql: { Int: 'int', Date: 'date' },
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
    expect(await response.json()).toMatchObject({ invoiceCount: 2, total: 1000, page: 2, pageSize: 50 });
  });
  it('does not return stale branch data when session and page disagree', async () => {
    expect((await GET(req('year=2026&month=12&expectedBranchId=5'))).status).toBe(409);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('rejects invalid periods before running SQL', async () => {
    expect((await GET(req('year=2026&month=13'))).status).toBe(400);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
});
