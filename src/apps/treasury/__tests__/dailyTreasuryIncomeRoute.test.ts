import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const fixture = vi.hoisted(() => ({
  requireBranch: vi.fn(),
  tenantForBranch: vi.fn(),
  requests: [] as { query: string; bindings: Record<string, string | number> }[],
  failDetail: false,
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
  getPool: async () => ({
    request() {
      const bindings: Record<string, string | number> = {};
      return {
        input(name: string, _type: unknown, value: string | number) {
          bindings[name] = value;
          return this;
        },
        async query(query: string) {
          fixture.requests.push({ query, bindings });
          if (query.includes('WITH Incoming')) {
            if (fixture.failDetail) throw Error('optional analytical read failed');
            return {
              recordsets: [[{ Inflow: 30, InvoiceType: 'مبيعات', InvoiceId: 12 }],
                [{ InvoiceType: 'مبيعات', InvoiceId: 12, DetailId: 1, ProductType: 'pro', LineNet: 30 }]],
            };
          }
          if (query.includes('AS Net')) return { recordset: [{
            PaymentID: 3, PaymentMethod: 'نقدي', Inflow: 30, Outflow: 5, Net: 25,
            SalesInflow: 30, IncomeInflow: 0, TransactionCount: 2,
          }] };
          return { recordset: [] };
        },
      };
    },
  }),
}));

import { GET } from '@/app/api/treasury/daily-summary/route';

const request = (query: string) => new NextRequest('http://localhost/api/treasury/daily-summary?' + query);

describe('daily treasury source read', () => {
  beforeEach(() => {
    fixture.requireBranch.mockResolvedValue({ branchId: 4 });
    fixture.tenantForBranch.mockResolvedValue('41afdb6a-0000-4000-8000-111111111111');
    fixture.requests.length = 0;
    fixture.failDetail = false;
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
    for (const clause of ['cm.BranchID = @branchId', 'd.NewDay = @newDay', 'cm.invDate >= @dateFrom AND cm.invDate <= @dateTo', 'sm.ID = @shiftMoveId', 'sm.UserID = @userId']) {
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
});
