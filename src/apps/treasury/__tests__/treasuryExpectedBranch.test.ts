import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const fixture = vi.hoisted(() => ({
  getPool: vi.fn(),
  requireBranch: vi.fn(),
  readLedger: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ getPool: fixture.getPool, sql: {} }));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: fixture.requireBranch,
  isActiveBranchContext: (value: { branchId?: number }) => value.branchId != null,
}));
vi.mock('@/lib/services/employeeLedgerService', () => ({ getEmployeeLedgerOutstandingTotals: fixture.readLedger }));
vi.mock('@/lib/services/employeeLedgerFundingService', () => ({ EMPLOYEE_FUNDING_CATEGORY_NAME: 'تمويل' }));
vi.mock('@/lib/accounting/financialReportClassificationService', () => ({ maybeBuildClassificationPayloadForDateRange: vi.fn() }));
vi.mock('@/lib/accounting/financialReportFlags', () => ({ isFinancialReportClassificationEnabled: () => false }));

import { GET as current } from '@/app/api/treasury/current/route';
import { GET as summary } from '@/app/api/treasury/daily-summary/route';
import { GET as movements } from '@/app/api/treasury/movements/route';
import { GET as hold } from '@/app/api/treasury/hold-breakdown/route';

const routes = { current, 'daily-summary': summary, movements, 'hold-breakdown': hold };
beforeEach(() => {
  fixture.getPool.mockReset();
  fixture.readLedger.mockReset();
  fixture.requireBranch.mockResolvedValue({ branchId: 4, canViewReports: true });
});

it.each(Object.entries(routes))('%s refuses a stale, malformed or ambiguous viewed branch before financial data is queried', async (endpoint, get) => {
  for (const value of ['expectedBranchId=9', 'expectedBranchId=04', 'expectedBranchId=4.0', 'expectedBranchId=', 'expectedBranchId=4&expectedBranchId=9']) {
    const request = new NextRequest(`http://localhost/api/treasury/${endpoint}?${value}&branchId=4`);
    const result = await get(request);
    expect(result.status).toBe(409);
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(await result.json()).toMatchObject({ code: 'TREASURY_BRANCH_MISMATCH' });
  }
  expect(fixture.getPool).not.toHaveBeenCalled();
  expect(fixture.readLedger).not.toHaveBeenCalled();
});

it('lets the signed viewed branch and older callers without the assertion use the same bound branch', async () => {
  const branchBinding = vi.fn();
  fixture.getPool.mockResolvedValue({ request() {
    return {
      input(name: string, _type: unknown, value: unknown) { branchBinding(name, value); return this; },
      query: async () => ({ recordset: [] }),
    };
  } });
  for (const tail of ['expectedBranchId=4&branchId=9', 'branchId=9']) {
    expect((await current(new NextRequest('http://localhost/api/treasury/current?' + tail))).status).toBe(200);
  }
  expect(branchBinding.mock.calls.every(([name, value]) => name === 'branchId' && value === 4)).toBe(true);
});
