import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));
const fake = vi.hoisted(() => ({ session: vi.fn(), query: vi.fn(), branches: vi.fn() }));
vi.mock('@/lib/cut-club/memberOtp', () => ({
  secureBffKey: (auth: string | null) => auth === 'Bearer trusted-test-key',
  getCutClubSession: fake.session,
  ClubAuthError: class ClubAuthError extends Error { constructor(public code: string, public status: number) { super(code); } },
}));
vi.mock('@/lib/db', () => ({
  getPool: async () => ({ request: () => { const r = { input: () => r, query: fake.query }; return r; } }),
  sql: { UniqueIdentifier: 'uuid', Int: 'int', NVarChar: () => 'nvarchar' },
}));
vi.mock('@/lib/booking/publicBookingBranchContext', () => ({ listPublicDiscoverableBranches: fake.branches }));
vi.mock('@/lib/pricing/sources/cutClubVoucher', () => ({ LIVE_HOLD_SQL: 'HOLD' }));
vi.mock('@/lib/reports/companyInvoiceScope', () => ({ companyInvoicePredicate: () => '1=1' }));
import { coinMultiplierFrom, daysLeft, lastVisitFromLines } from '@/lib/booking/memberBookingHints';
import { GET } from '@/app/api/public/cut-club/booking/hints/route';

const ask = (auth = 'Bearer trusted-test-key') => GET(new NextRequest('https://ops.cutsaloon.com/api/public/cut-club/booking/hints', {
  headers: { Authorization: auth, 'x-cut-club-session': 'S'.repeat(43) } }));

describe('lastVisitFromLines', () => {
  const head = { invDate: new Date('2026-12-01T10:00:00Z'), BranchID: 1 };
  it('keeps each service once and picks the barber who did most of it', () => {
    const v = lastVisitFromLines(head, [
      { ProID: 5, EmpID: 9, EmpOk: 1 }, { ProID: 7, EmpID: 4, EmpOk: 1 }, { ProID: 5, EmpID: 4, EmpOk: 1 },
    ], new Map([[1, 'GLEEM']]));
    expect(v).toEqual({ visitDate: '2026-12-01', branchCode: 'GLEEM', empId: 4, serviceIds: [5, 7] });
  });
  it('drops a barber of another salon and a branch not open for booking', () => {
    const v = lastVisitFromLines({ ...head, BranchID: 2 }, [{ ProID: 5, EmpID: 9, EmpOk: 0 }], new Map([[1, 'GLEEM']]));
    expect(v).toEqual({ visitDate: '2026-12-01', branchCode: null, empId: null, serviceIds: [5] });
  });
  it('gives nothing when the visit has no service', () => {
    expect(lastVisitFromLines(head, [{ ProID: null, EmpID: 3, EmpOk: 1 }], new Map())).toBeNull();
  });
});

describe('coinMultiplierFrom', () => {
  it('reads the tier multiplier and falls back to 1', () => {
    expect(coinMultiplierFrom('1.30')).toBe(1.3);
    expect(coinMultiplierFrom(null)).toBe(1);
    expect(coinMultiplierFrom(0.5)).toBe(1);
    expect(coinMultiplierFrom(9)).toBe(3);
  });
});

describe('daysLeft', () => {
  it('rounds up and never goes below zero', () => {
    const now = new Date('2026-12-26T12:00:00Z');
    expect(daysLeft(new Date('2026-12-26T18:00:00Z'), now)).toBe(1);
    expect(daysLeft(new Date('2026-12-29T12:00:00Z'), now)).toBe(3);
    expect(daysLeft(new Date('2026-12-25T12:00:00Z'), now)).toBe(0);
  });
});

describe('GET /api/public/cut-club/booking/hints', () => {
  beforeEach(() => { for (const f of Object.values(fake)) f.mockReset(); delete process.env.BOOKING_MEMBER_HINTS_ENABLED; });
  it('refuses a caller without the website key', async () => {
    expect((await ask('Bearer nope')).status).toBe(401);
    expect(fake.session).not.toHaveBeenCalled();
  });
  it('is off when the switch says false', async () => {
    process.env.BOOKING_MEMBER_HINTS_ENABLED = 'false';
    expect((await ask()).status).toBe(404);
  });
  it('answers 401 with no session', async () => {
    fake.session.mockResolvedValue(null);
    expect((await ask()).status).toBe(401);
  });
  it('gives an unlinked phone empty hints without reading sales', async () => {
    fake.session.mockResolvedValue({ accountId: 'a', tenantId: 't', legacyClientId: null, linkStatus: 'UNLINKED' });
    expect(await (await ask()).json()).toEqual({ ok: true, lastVisit: null, expiringVouchers: [] });
    expect(fake.query).not.toHaveBeenCalled();
  });
  it('gives a linked member their last visit and vouchers that run out soon', async () => {
    fake.session.mockResolvedValue({ accountId: 'a', tenantId: 't', legacyClientId: 7, linkStatus: 'ACTIVE' });
    fake.branches.mockResolvedValue([{ branchId: 3, branchCode: 'CAMP' }]);
    const soon = new Date(Date.now() + 2 * 86_400_000 - 60_000);
    fake.query.mockImplementation(async (q: string) => {
      if (q.includes('FROM dbo.TblinvServHead')) return { recordset: [{ invID: 50, invType: 'مبيعات', invDate: new Date('2026-12-20T00:00:00Z'), BranchID: 3 }] };
      if (q.includes('FROM dbo.TblClientInventory')) return { recordset: [{ InventoryID: 11, NameAr: 'خصم 20% قص', ServiceID: 5, ExpiresAt: soon }] };
      if (q.includes('FROM dbo.TblinvServDetail')) return { recordset: [{ ProID: 5, EmpID: 9, EmpOk: 1 }] };
      if (q.includes('FROM dbo.TblClientLoyalty')) return { recordset: [{ PointsMultiplier: '1.10' }] };
      throw new Error('unexpected query');
    });
    const body = await (await ask()).json();
    expect(body.lastVisit).toEqual({ visitDate: '2026-12-20', branchCode: 'CAMP', empId: 9, serviceIds: [5] });
    expect(body.expiringVouchers).toEqual([{ id: '11', title: 'خصم 20% قص', serviceId: 5, expiresAt: soon.toISOString(), daysLeft: 2 }]);
    expect(body.coinMultiplier).toBe(1.1);
    for (const [q] of fake.query.mock.calls) expect(q).toContain('@tenant');
  });
});
