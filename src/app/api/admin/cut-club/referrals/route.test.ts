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
    expect(readLedger).toHaveBeenCalledWith('session-tenant', 'DECEMBER_EXAM_2026', 2);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ ok: true, rows: [], hasMore: false });
  });

  it.each(['?page=0', '?page=10001', '?campaign=BAD%20CODE'])('rejects invalid filters %s', async query => {
    expect((await GET(request(query))).status).toBe(400);
    expect(readLedger).not.toHaveBeenCalled();
  });

  it('returns an unavailable status when the ledger cannot be read', async () => {
    readLedger.mockRejectedValue(new Error('SQL unavailable'));
    expect((await GET(request())).status).toBe(503);
  });
});
