import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  owner: vi.fn(),
  query: vi.fn(),
  inputs: {} as Record<string, unknown>,
}));
vi.mock('@/lib/client/clientPhoneLookup', () => ({ lookupClientIdByPhone: fake.owner }));
vi.mock('@/lib/db', () => ({
  getPool: async () => ({ request: () => {
    const req = {
      input: (name: string, _type: unknown, value: unknown) => { fake.inputs[name] = value; return req; },
      query: fake.query,
    };
    return req;
  } }),
  sql: { UniqueIdentifier: 'uuid', NVarChar: (size: number) => 'nvarchar-' + size, Int: 'int', DateTime2: 'datetime2', Date: 'date' },
}));
import { listPublicUpcomingBookings } from '@/lib/booking/publicBookingReader';

const tenantId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const phone = '201001234567';
const input = { tenantId, phone, memberClientId: 7, limit: 25 };
describe('upcoming booking reader exact member scope (mock SQL request boundary)', () => {
  beforeEach(() => {
    fake.inputs = {};
    fake.owner.mockReset().mockResolvedValue({ clientId: 7, matchCount: 1, ambiguous: false });
    fake.query.mockReset().mockResolvedValue({ recordset: [] });
  });
  it('scopes the SQL request to exact linked owner AND tenant, across its allowed branches', async () => {
    expect(await listPublicUpcomingBookings(input)).toEqual({ bookings: [], meta: { count: 0, hasMore: false } });
    expect(fake.owner).toHaveBeenCalledWith(tenantId, '01001234567');
    const sql = String(fake.query.mock.calls[0][0]);
    expect(sql).toMatch(/c\.ClientID = @memberClientId AND c\.Mobile IN/);
    expect(sql).toContain('c.TenantId = @tenantId');
    expect(sql).toContain('b.BranchID');
    expect(fake.inputs).toMatchObject({ memberClientId: 7, tenantId, mobileV0: '01001234567', take: 26 });
  });
  it.each([
    { clientId: 8, matchCount: 1, ambiguous: false },
    { clientId: null, matchCount: 2, ambiguous: true },
    { clientId: null, matchCount: 0, ambiguous: false },
  ])('refuses stale or non-unique linked account before querying booking data', async (owner) => {
    fake.owner.mockResolvedValue(owner);
    await expect(listPublicUpcomingBookings(input)).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND_OR_UNAUTHORIZED' });
    expect(fake.query).not.toHaveBeenCalled();
  });
  it('refuses invalid member id without issuing lookup', async () => {
    await expect(listPublicUpcomingBookings({ ...input, memberClientId: 0 })).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND_OR_UNAUTHORIZED' });
    expect(fake.query).not.toHaveBeenCalled();
    expect(fake.owner).not.toHaveBeenCalled();
  });
  it('preserves the existing non-member lookup contract', async () => {
    await listPublicUpcomingBookings({ tenantId, phone, limit: 10 });
    expect(String(fake.query.mock.calls[0][0])).toContain('WHERE c.Mobile = @phone');
    expect(fake.inputs).not.toHaveProperty('memberClientId');
    expect(fake.inputs).not.toHaveProperty('mobileV0');
  });
});
