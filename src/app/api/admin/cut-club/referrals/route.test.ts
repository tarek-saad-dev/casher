import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const { requireAdmin, readLedger } = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  readLedger: vi.fn(),
}));

vi.mock('@/lib/api-auth', () => ({
  requireAdmin,
  isAuthResult: (value: unknown) => !(value instanceof Response),
}));
vi.mock('@/lib/referrals/campaignReferralLedger', () => ({ readCampaignReferralLedger: readLedger }));

const request = (query = '') => new NextRequest('http://localhost/api/admin/cut-club/referrals' + query);

describe('campaign referral ledger API', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    requireAdmin.mockResolvedValue({ tenantId: 'session-tenant' });
  });

  it('denies non-admin users before reading the ledger', async () => {
    requireAdmin.mockResolvedValue(NextResponse.json({}, { status: 403 }));
    expect((await GET(request())).status).toBe(403);
    expect(readLedger).not.toHaveBeenCalled();
  });

  it('uses only the authenticated tenant and prevents response caching', async () => {
    readLedger.mockResolvedValue({ rows: [], hasMore: false });
    const response = await GET(request('?campaign=DECEMBER_EXAM_2026&page=2&tenantId=other'));
    expect(readLedger).toHaveBeenCalledWith('session-tenant', 'DECEMBER_EXAM_2026', 2, null, null);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ ok: true, rows: [], hasMore: false });
  });

  it.each(['?page=0', '?page=10001', '?campaign=BAD%20CODE', '?status=UNKNOWN', '?status=', '?invoiceId=0', '?invoiceId=-1', '?invoiceId=1.5', '?invoiceId=2147483648', '?invoiceId=1e2', '?invoiceId='])('rejects invalid filters %s', async query => {
    expect((await GET(request(query))).status).toBe(400);
    expect(readLedger).not.toHaveBeenCalled();
  });

  it('passes combined validated filters and ignores a supplied tenant', async () => {
    readLedger.mockResolvedValue({ rows: [], hasMore: false });
    const response = await GET(request('?campaign=DECEMBER_EXAM_2026&status=CONFIRMED&invoiceId=42&page=3&tenantId=other'));
    expect(response.status).toBe(200);
    expect(readLedger).toHaveBeenCalledWith('session-tenant', 'DECEMBER_EXAM_2026', 3, 'CONFIRMED', 42);
  });

  it('returns an unavailable status when the ledger cannot be read', async () => {
    readLedger.mockRejectedValue(new Error('SQL unavailable'));
    expect((await GET(request())).status).toBe(503);
  });
});
