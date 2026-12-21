
import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), branch: vi.fn(), pool: vi.fn(), tenant: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: mocks.authorize,
  isAuthResult: (state: unknown) => !(state instanceof Response),
}));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: mocks.branch,
  isActiveBranchContext: (state: unknown) => !(state instanceof Response),
}));
vi.mock('@/platform/masterData/tenantScope', () => ({ tenantIdForBranchContext: mocks.tenant }));
vi.mock('@/lib/db', () => ({
  getPool: mocks.pool,
  sql: { Int: 'int', Date: 'date', UniqueIdentifier: 'tenant' },
}));
import { GET } from './route';

const req = (extra = '', suffix = 'dateFrom=2026-12-01&dateTo=2026-12-21') =>
  new NextRequest('http://localhost/api/treasury/invoice-reconciliation?' + suffix + '&' + extra);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorize.mockResolvedValue({ roles: ['admin'], isSuperAdmin: false });
  mocks.branch.mockResolvedValue({ branchId: 4, branchName: 'Gleem', canViewReports: true });
  mocks.tenant.mockResolvedValue('0db3ccc6-8fc1-4cc7-943a-5df7145bf586');
});

it('requires both page entitlements, manager role and active branch report access', async () => {
  mocks.authorize.mockResolvedValueOnce({ roles: ['cashier'], isSuperAdmin: false });
  expect((await GET(req('expectedBranchId=4'))).status).toBe(403);
  mocks.authorize.mockImplementationOnce(async () => ({ roles: ['admin'], isSuperAdmin: false }))
    .mockResolvedValueOnce(NextResponse.json({}, { status: 403 }));
  expect((await GET(req('expectedBranchId=4'))).status).toBe(403);
  mocks.branch.mockResolvedValueOnce({ branchId: 4, canViewReports: false });
  expect((await GET(req('expectedBranchId=4'))).status).toBe(403);
  expect(mocks.authorize).toHaveBeenCalledWith('/treasury/daily');
  expect(mocks.authorize).toHaveBeenCalledWith('/admin/reports/employee-services');
  expect(mocks.pool).not.toHaveBeenCalled();
});

it('rejects ambiguous ranges and stale branch IDs before reading finances', async () => {
  expect((await GET(req('expectedBranchId=3'))).status).toBe(409);
  expect((await GET(req('expectedBranchId=4', 'dateFrom=2026-02-30&dateTo=2026-12-21'))).status).toBe(400);
  expect((await GET(req('expectedBranchId=4&shiftMoveId=2abc'))).status).toBe(400);
  expect((await GET(req('expectedBranchId=4&cashDateBasis=business-day'))).status).toBe(400);
  expect(mocks.pool).not.toHaveBeenCalled();
});

it('binds posted cashier and shift filters and the signed branch while retaining invoice-date scope', async () => {
  const bindings = new Map<string, unknown>();
  const cmd = {
    input(name: string, _type: unknown, value: unknown) { bindings.set(name, value); return this; },
    query: vi.fn(async (sql: string) => ({ sql, recordsets: [[], [], [{ treasuryTotal: 0 }], [], []] })),
  };
  mocks.pool.mockResolvedValue({ request: () => cmd });
  const r = await GET(req('expectedBranchId=4&branchId=999&newDay=2026-12-21&shiftMoveId=7&userId=8'));
  expect(r.status).toBe(200);
  expect(r.headers.get('cache-control')).toBe('private, no-store');
  expect(bindings.get('branchId')).toBe(4);
  expect(bindings.get('shiftMoveId')).toBe(7);
  expect(bindings.get('userId')).toBe(8);
  expect(bindings.get('dateFrom')).toBe('2026-12-01');
  const statement = cmd.query.mock.calls[0][0];
  expect(statement).toContain('CAST(h.invDate AS date) >= @dateFrom');
  expect(statement).toContain('cm.invDate >= @dateFrom AND cm.invDate <= @dateTo');
  expect(statement).toContain('sm.ID = @shiftMoveId');
  expect(statement).toContain('sm.UserID = @userId');
  expect(statement).not.toContain('ClientID');

  const dayOnly = await GET(req('expectedBranchId=4&cashDateBasis=business-day&newDay=2026-12-21'));
  expect(dayOnly.status).toBe(200);
  const sql = cmd.query.mock.calls[1][0];
  expect(sql).toContain('d.NewDay = @newDay');
  expect(sql).toContain('CAST(h.invDate AS date) >= @dateFrom');
  expect(sql).not.toContain('cm.invDate >= @dateFrom');
});

it('returns aggregate-only invoice period figures through the same access and SQL path', async () => {
  const makeGroup = (InvoiceId: number, Inflow: number) => ({
    InvoiceType: 'مبيعات', InvoiceId, Inflow,
  });
  const makeLine = (InvoiceId: number, IsProduct: number, LineNet: number) => ({
    InvoiceType: 'مبيعات', InvoiceId, DetailId: InvoiceId * 10 + IsProduct,
    EmployeeId: IsProduct ? null : 1, ProductType: IsProduct ? 'pro' : 'serv', LineNet,
  });
  const makeHeader = (invID: number, invoiceDate: string | null, grandTotal: number, employeeCohort: number) => ({
    invID, invType: 'مبيعات', invoiceDate, grandTotal, subTotal: grandTotal,
    disVal: 0, employeeCohort, productOnlyExcluded: 0,
  });
  const cmd = {
    input() { return this; },
    query: vi.fn(async () => ({ recordsets: [
      [makeHeader(1, '2026-12-01', 120, 1), makeHeader(2, '2026-11-30', 50, 0),
       makeHeader(3, '2026-12-22', 20, 0), makeHeader(4, null, 10, 0),
       makeHeader(5, '2026-12-02', 75, 1)],
      [{ detailId: 1, invID: 1, invType: 'مبيعات', empId: 1, proId: 101, lineTotal: 120 },
       { detailId: 5, invID: 5, invType: 'مبيعات', empId: 1, proId: 101, lineTotal: 75 }],
      [{ treasuryTotal: 180 }],
      [makeGroup(1, 100), makeGroup(2, 50), makeGroup(3, 20), makeGroup(4, 10)],
      [makeLine(1, 0, 80), makeLine(1, 1, 20), makeLine(2, 0, 50),
       makeLine(3, 0, 20), makeLine(4, 0, 10)],
    ] })),
  };
  mocks.pool.mockResolvedValue({ request: () => cmd });
  const r = await GET(req('expectedBranchId=4&view=period-summary'));
  expect(r.status).toBe(200);
  expect(r.headers.get('cache-control')).toBe('private, no-store');
  const body = await r.json();
  expect(body.rows).toBeUndefined();
  expect(body.periodSummary).toEqual({
    employeeInvoiceNet: 195,
    priorInvoiceServiceCash: 50,
    selectedPeriodServiceCash: 80,
    laterInvoiceServiceCash: 20,
    undatedInvoiceServiceCash: 10,
    serviceCash: 160,
    productCash: 20,
    totalCash: 180,
  });
});
