import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const fixture = vi.hoisted(() => ({
  requireBranch: vi.fn(),
  tenantForBranch: vi.fn(),
  requirePage: vi.fn(),
  requests: [] as { query: string; bindings: Record<string, string | number> }[],
  failDetail: false,
  pairOut: 2,
  unknownLine: false,
  professionalFixture: false,
  failEnrichment: false,
  missingProofSchema: false,
  mismatchProof: false,
  equalGrossCategoryChange: false,
  hangEnrichment: false,
  cancel: vi.fn(),
}));

vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: fixture.requirePage,
  isAuthResult: (value: { ok?: boolean }) => value.ok === true,
}));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: fixture.requireBranch,
  isActiveBranchContext: (value: { branchId?: number }) => value.branchId != null,
}));
vi.mock('@/platform/masterData/tenantScope', () => ({
  tenantIdForBranchContext: fixture.tenantForBranch,
}));
vi.mock('@/lib/accounting/financialReportFlags', () => ({ isFinancialReportClassificationEnabled: () => false }));
vi.mock('@/lib/accounting/financialReportClassificationService', () => ({ maybeBuildClassificationPayloadForDateRange: vi.fn() }));
vi.mock('@/lib/services/employeeLedgerFundingService', () => ({ EMPLOYEE_FUNDING_CATEGORY_NAME: 'تمويل' }));
vi.mock('@/lib/db', () => ({
  getPool: async () => {
    setCashMoveReversalColumnsCacheForTests(true);
    return {
    request() {
      const bindings: Record<string, string | number> = {};
      return {
        cancel: fixture.cancel,
        input(name: string, _type: unknown, value: string | number) {
          bindings[name] = value;
          return this;
        },
        async query(query: string) {
          fixture.requests.push({ query, bindings });
          if (query.includes('AS hasLedger')) return { recordset: [{ hasLedger: 1, hasSettlement: fixture.missingProofSchema ? 0 : 1 }] };
          if (query.includes('WITH Incoming')) {
            if (fixture.hangEnrichment && query.includes('AS ProfessionalCashInKind')) return await new Promise<never>(() => {});
            if (fixture.failEnrichment && query.includes('AS ProfessionalCashInKind')) throw Error('proven schema unavailable');
            if (fixture.professionalFixture) return {
              recordsets: [[
                { Inflow: 20, InvoiceType: 'مبيعات', InvoiceId: 12 },
                { Inflow: fixture.mismatchProof && query.includes('AS ProfessionalCashInKind') ? 6 : 5, InvoiceType: 'ايرادات', CategoryName: 'تبس', CategoryId: 8, ProfessionalCashInKind: 'employee-tips' },
                { Inflow: 3, InvoiceType: 'ايرادات', CategoryName: 'معادلة', CategoryId: 9 },
                { Inflow: 2, InvoiceType: 'ايرادات', CategoryName: 'تحويل', CategoryId: 10, InternalPaymentTransfer: 1 },
              ].map((row, index) => ({ ...row, CashMoveCount: '1', CashMoveIdMin: 91 + index, CashMoveIdMax: 91 + index,
                CashMoveIdSum: String(91 + index), ...(fixture.equalGrossCategoryChange && index === 1 && query.includes('AS ProfessionalCashInKind')
                  ? { CategoryName: 'تسوية مختلفة', CategoryId: 20 } : {}),
              })), [{ InvoiceType: 'مبيعات', InvoiceId: 12, DetailId: 1, ProductId: 1, ProductType: 'pro', LineNet: 20 }]],
            };
            if (fixture.failDetail) throw Error('optional analytical read failed');
            return {
              recordsets: [[{ Inflow: 30, InvoiceType: 'مبيعات', InvoiceId: 12 }],
                [{ InvoiceType: 'مبيعات', InvoiceId: 12, DetailId: 1, ProductId: 8, ProductName: 'صنف', EmployeeId: 2, ProductType: fixture.unknownLine ? 'legacy' : 'pro', RecordedLineType: 'legacy', CatalogType: 'pro', CategoryType: null, LineNet: 30 }]],
            };
          }
          if (query.includes('WITH scoped AS')) return { recordset: [{ transferIn: 2, transferOut: fixture.pairOut }] };
          if (query.includes('AS Net')) return { recordset: [{
            PaymentID: 3, PaymentMethod: 'نقدي', Inflow: 30, Outflow: 5, Net: 25,
            SalesInflow: 30, IncomeInflow: 0, TransactionCount: 2,
          }] };
          return { recordset: [] };
        },
      };
    },
  };
  },
}));

import { GET } from '@/app/api/treasury/daily-summary/route';
import { setCashMoveReversalColumnsCacheForTests } from '@/lib/treasury/liveCashMoveSql';

const request = (query: string) => new NextRequest('http://localhost/api/treasury/daily-summary?' + query);

describe('daily treasury source read', () => {
  beforeEach(() => {
    fixture.requireBranch.mockResolvedValue({ branchId: 4, canViewReports: true });
    fixture.requirePage.mockResolvedValue({ ok: true, roles: ['manager'] });
    fixture.tenantForBranch.mockResolvedValue('41afdb6a-0000-4000-8000-111111111111');
    fixture.requests.length = 0;
    fixture.failDetail = false;
    fixture.pairOut = 2;
    fixture.unknownLine = false;
    fixture.professionalFixture = false;
    fixture.failEnrichment = false;
    fixture.missingProofSchema = false;
    fixture.mismatchProof = false;
    fixture.equalGrossCategoryChange = false;
    fixture.hangEnrichment = false;
    fixture.cancel.mockClear();
    fixture.requirePage.mockClear();
    setCashMoveReversalColumnsCacheForTests(null);
  });

  it('requires active branch and never queries for an unauthorized request', async () => {
    fixture.requireBranch.mockResolvedValue(NextResponse.json({}, { status: 401 }));
    const response = await GET(request('includeIncomeSources=1&dateFrom=2026-12-21'));
    expect(response.status).toBe(401);
    expect(fixture.requests).toHaveLength(0);
  });

  it('binds the same authenticated branch and exact business-date/shift/user filters', async () => {
    const response = await GET(request('includeIncomeSources=1&branchId=99&newDay=2026-12-21&dateFrom=2026-12-21&dateTo=2026-12-21&shiftMoveId=8&userId=6'));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.summary).toMatchObject({ totalInflow: 30, totalOutflow: 5, grandNet: 25 });
    expect(data.incomeSources).toEqual([{ key: 'products', label: 'مبيعات المنتجات', amount: 30 }]);
    const original = fixture.requests.find(r => r.query.includes('AS Net'))!;
    const detail = fixture.requests.find(r => r.query.includes('WITH Incoming'))!;
    const scoped = { branchId: 4, newDay: '2026-12-21', dateFrom: '2026-12-21', dateTo: '2026-12-21', shiftMoveId: 8, userId: 6 };
    expect(original.bindings).toMatchObject(scoped);
    expect(detail.bindings).toMatchObject(scoped);
    for (const clause of ['cm.BranchID = @branchId', 'd.NewDay = @newDay', 'cm.invDate >= @dateFrom AND cm.invDate <= @dateTo', 'sm.ID = @shiftMoveId', 'sm.UserID = @userId', 'cm.ReversalOfCashMoveId IS NULL']) {
      expect(original.query).toContain(clause);
      expect(detail.query).toContain(clause);
    }
    expect(detail.query).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|MERGE)\b/i);
  });

  it('keeps the card and payment summary available if the new read fails', async () => {
    fixture.failDetail = true;
    const response = await GET(request('includeIncomeSources=1&shiftMoveId=8'));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.summary.totalInflow).toBe(30);
    expect(data.incomeSources).toBeNull();
  });

  it('does not read an unscoped or unrequested breakdown', async () => {
    for (const query of ['includeIncomeSources=1&userId=6', 'newDay=2026-12-21']) {
      const response = await GET(request(query));
      expect(await response.json()).not.toHaveProperty('incomeSources');
    }
    expect(fixture.requests.some(r => r.query.includes('WITH Incoming'))).toBe(false);
  });

  it('denies invoice evidence without manager role, page, or active-branch report access', async () => {
    const q = 'includeUntypedInvoiceEvidence=1&expectedBranchId=4&newDay=2026-12-21';
    fixture.requirePage.mockResolvedValueOnce(NextResponse.json({}, { status: 403 }));
    expect((await GET(request(q))).status).toBe(403);
    fixture.requirePage.mockResolvedValueOnce({ ok: true, roles: ['cashier'] });
    expect((await GET(request(q))).status).toBe(403);
    fixture.requireBranch.mockResolvedValueOnce({ branchId: 4, canViewReports: false });
    expect((await GET(request(q))).status).toBe(403);
    expect(fixture.requests).toEqual([]);
  });

  it('rejects stale branch and unbounded evidence before financial SQL', async () => {
    expect((await GET(request('includeUntypedInvoiceEvidence=1&expectedBranchId=5&newDay=2026-12-21'))).status).toBe(409);
    expect((await GET(request('includeUntypedInvoiceEvidence=1&expectedBranchId=4&userId=8'))).status).toBe(400);
    expect(fixture.requests).toEqual([]);
  });

  it('returns only reconciled allocated invoice lines and raw type evidence using exact scope', async () => {
    fixture.unknownLine = true;
    const response = await GET(request('includeUntypedInvoiceEvidence=1&expectedBranchId=4&newDay=2026-12-21&shiftMoveId=7&userId=9&branchId=99'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ branchId: 4, amount: 30, lines: [{
      invoiceId: 12, invoiceType: 'مبيعات', lineId: 1, productId: 8, productName: 'صنف', amount: 30,
      recordedLineType: 'legacy', catalogType: 'pro', categoryType: null,
    }] });
    expect(fixture.requirePage).toHaveBeenCalledWith('/treasury/daily');
    const detail = fixture.requests.find(r => r.query.includes('WITH Incoming'))!;
    expect(detail.bindings).toMatchObject({ branchId: 4, newDay: '2026-12-21', shiftMoveId: 7, userId: 9 });
    expect(detail.query).toContain('d.ProType AS RecordedLineType');
    expect(detail.query).toContain('p.ProName AS ProductName');
    expect(detail.query).toContain('p.TenantId = @tenantId');
    expect(detail.query).not.toContain('ClientID');
  });

  it('strictly bounds evidence without changing existing daily summary range behavior', async () => {
    const flag = 'includeUntypedInvoiceEvidence=1&expectedBranchId=4&';
    for (const query of [
      'newDay=2026-02-30', 'dateFrom=2020-01-01&dateTo=2026-12-31',
      'dateFrom=2026-12-31&dateTo=2026-12-01', 'dateFrom=2026-12-01',
      'newDay=2026-12-21&shiftMoveId=7abc', 'newDay=2026-12-21&userId=0',
      'dateFrom=2026-12-01&dateTo=2027-02-01',
    ]) expect((await GET(request(flag + query))).status).toBe(400);
    expect(fixture.requests).toEqual([]);
    expect((await GET(request(flag + 'dateFrom=2026-12-01&dateTo=2027-01-31'))).status).toBe(200);
    expect((await GET(request('dateFrom=2020-01-01&dateTo=2026-12-31'))).status).toBe(200);
  });

});


describe('opt-in professional treasury sections', () => {
  const query = 'includeIncomeSources=1&includeProfessionalIncomeGroups=1&expectedBranchId=4&newDay=2026-12-21';

  beforeEach(() => {
    fixture.requireBranch.mockResolvedValue({ branchId: 4, canViewReports: true });
    fixture.requirePage.mockClear();
    fixture.requirePage.mockResolvedValue({ ok: true, roles: ['manager'] });
    fixture.requests.length = 0;
    fixture.failDetail = false;
    fixture.professionalFixture = true;
    fixture.failEnrichment = false;
    fixture.missingProofSchema = false;
    fixture.mismatchProof = false;
    fixture.equalGrossCategoryChange = false;
    fixture.hangEnrichment = false;
    fixture.cancel.mockClear();
  });

  it('adds manager-only proof sections without changing any old closing sum or route payload field', async () => {
    const result = await GET(request(query));
    const payload = await result.json();
    expect(payload.summary).toMatchObject({ totalInflow: 30, totalOutflow: 5, grandNet: 25 });
    expect(payload.incomeSources.map((row: { label: string }) => row.label)).toContain('تبس');
    expect(payload.professionalIncomeSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'employee-tips', amount: 5 }),
      expect.objectContaining({ key: 'internal-payment-transfers', amount: 2 }),
      expect.objectContaining({ label: 'معادلة', amount: 3 }),
    ]));
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(fixture.requirePage).toHaveBeenCalledWith('/treasury/daily');
    const read = fixture.requests.find(x => x.query.includes('AS ProfessionalCashInKind'))!;
    expect(read.bindings).toMatchObject({ branchId: 4, newDay: '2026-12-21' });
    expect(read.query).toContain('cm.BranchID = @branchId');
    expect(read.query).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|MERGE)\b/i);
  });

  it('groups a month-to-date cash date-range without narrowing to the open business day', async () => {
    const result = await GET(request(query.replace('newDay=2026-12-21', 'dateFrom=2026-12-01&dateTo=2026-12-21')));
    const body = await result.json();
    expect(body.summary).toMatchObject({ totalInflow: 30, totalOutflow: 5, grandNet: 25 });
    expect(body.professionalIncomeSources.reduce((sum: number, source: { amount: number }) => sum + source.amount, 0)).toBe(30);
    const proofRead = fixture.requests.find(x => x.query.includes('AS ProfessionalCashInKind'))!;
    expect(proofRead.bindings).toMatchObject({ branchId: 4, dateFrom: '2026-12-01', dateTo: '2026-12-21' });
    expect(proofRead.bindings).not.toHaveProperty('newDay');
  });

  it('never queries role-sensitive proof for a cashier, stale branch, or invalid date scope', async () => {
    fixture.requirePage.mockResolvedValueOnce({ ok: true, roles: ['cashier'] });
    for (const q of [query, query.replace('&newDay=2026-12-21', '&dateFrom=2026-10-01&dateTo=2026-12-31')]) {
      const result = await GET(request(q));
      expect(result.status).toBe(200);
      expect(await result.json()).not.toHaveProperty('professionalIncomeSources');
    }
    fixture.requests.length = 0;
    const stale = await GET(request(query.replace('expectedBranchId=4', 'expectedBranchId=7')));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'TREASURY_BRANCH_MISMATCH' });
    expect(fixture.requests).toEqual([]);
  });

  it('falls back to plain reconciled sources if even one optional proof table/column is missing', async () => {
    fixture.missingProofSchema = true;
    const result = await GET(request(query));
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body).not.toHaveProperty('professionalIncomeSources');
    expect(body.summary.totalInflow).toBe(30);
    expect(body.incomeSources).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'products', amount: 20 })]));
    expect(fixture.requests.some(x => x.query.includes('WITH Incoming') && x.query.includes('AS ProfessionalCashInKind'))).toBe(false);
  });

  it('keeps the original cash breakdown when the optional grouping has a concurrent cent mismatch', async () => {
    fixture.mismatchProof = true;
    const result = await GET(request(query));
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body).not.toHaveProperty('professionalIncomeSources');
    expect(body.summary.totalInflow).toBe(30);
    expect(body.incomeSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'products', amount: 20 }),
      expect.objectContaining({ label: 'تبس', amount: 5 }),
    ]));
  });

  it('keeps the baseline when an equal-total concurrent category replacement occurs', async () => {
    fixture.equalGrossCategoryChange = true;
    const result = await GET(request(query));
    expect(result.status).toBe(200);
    const body = await result.json();
    expect(body).not.toHaveProperty('professionalIncomeSources');
    expect(body.summary.totalInflow).toBe(30);
    expect(body.incomeSources).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'تبس', amount: 5 })]));
  });

  it('bounds slow optional proof without cancelling or replacing the ordinary cash-in read', async () => {
    fixture.hangEnrichment = true;
    vi.useFakeTimers();
    try {
      const pending = GET(request(query));
      await vi.advanceTimersByTimeAsync(1300);
      const result = await pending;
      expect(result.status).toBe(200);
      const body = await result.json();
      expect(body).not.toHaveProperty('professionalIncomeSources');
      expect(body.summary.totalInflow).toBe(30);
      expect(fixture.cancel).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('continues returning the old reconciled cash source data if optional proof fails', async () => {
    fixture.failEnrichment = true;
    const result = await GET(request(query));
    expect(result.status).toBe(200);
    const payload = await result.json();
    expect(payload).not.toHaveProperty('professionalIncomeSources');
    expect(payload.incomeSources).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'products', amount: 20 })]));
    expect(payload.summary.totalInflow).toBe(30);
    expect(fixture.requests.filter(x => x.query.includes('WITH Incoming'))).toHaveLength(2);
  });
});

it('returns pair-excluded display only alongside the original amount for raw cash and close', async () => {
  fixture.requireBranch.mockResolvedValue({ branchId: 4, canViewReports: true });
  fixture.pairOut = 2;
  const query = 'newDay=2026-12-21&shiftMoveId=8&userId=6';
  const raw = await (await GET(request(query))).json();
  const adjusted = await (await GET(request(query + '&includeMovementTotals=1'))).json();
  expect(adjusted.movementTotals).toEqual({ totalInflow: 28, totalOutflow: 3, internalTransferAmount: 2 });
  expect(adjusted.summary).toEqual(raw.summary);
  expect(adjusted.paymentMethods).toEqual(raw.paymentMethods);
  expect(raw.movementTotals).toBeUndefined();
  const pairs = fixture.requests.find(r => r.query.includes('WITH scoped AS'))!;
  expect(pairs.bindings).toMatchObject({ branchId: 4, newDay: '2026-12-21', shiftMoveId: 8, userId: 6 });
  fixture.pairOut = 1;
  const unbalanced = await (await GET(request(query + '&includeMovementTotals=1'))).json();
  expect(unbalanced.movementTotals).toBeUndefined();
});
