import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const fake = vi.hoisted(() => ({ session: vi.fn(), device: vi.fn(), list: vi.fn(), enabled: vi.fn(), capabilities: vi.fn(),rescheduleEnabled:vi.fn(),rescheduleCapabilities:vi.fn() }));
vi.mock('@/lib/cut-club/memberOtp', () => ({
  secureBffKey: (auth: string | null) => auth === 'Bearer fixture-key',
  getCutClubSession: fake.session,
  readCutClubSessionDevice: fake.device,
  ClubAuthError: class ClubAuthError extends Error {
    constructor(public code: string, public status: number) { super(code); }
  },
}));
vi.mock('@/lib/booking/publicBookingReader', () => ({
  listPublicUpcomingBookings: fake.list,
  PublicBookingReadError: class PublicBookingReadError extends Error {
    constructor(public code: string) { super(code); }
  },
}));
vi.mock('@/lib/booking/memberBookingCancellationGuard',()=>({memberCancellationCapabilityEnabled:fake.enabled,readMemberCancellationCapabilities:fake.capabilities}));
vi.mock('@/lib/booking/memberBookingRescheduleCapability',()=>({memberRescheduleCapabilityEnabled:fake.rescheduleEnabled,readMemberRescheduleCapabilities:fake.rescheduleCapabilities}));
import { GET } from '@/app/api/public/cut-club/booking/upcoming/route';
import { PublicBookingReadError } from '@/lib/booking/publicBookingReader';
const token = 'fixture-session';
const active = { accountId: 'fixture-account', tenantId: 'fixture-tenant', legacyClientId: 7, linkStatus: 'ACTIVE' };
const device = { accountId: active.accountId, phoneNormalized: '201001234567', otpAgeSeconds: 100 };
const ask = (auth = 'Bearer fixture-key', query = '') => GET(new NextRequest(
  'https://fixture.example/api/public/cut-club/booking/upcoming' + query,
  { headers: { authorization: auth, 'x-cut-club-session': token } },
));
const booking = (code: string, branchCode: string) => ({
  bookingId: 999, code, status: 'confirmed', statusLabel: 'confirmed', statusLabelAr: 'مؤكد',
  branch: { branchCode, branchName: branchCode, address: null, phone: null },
  barber: { empId: 3, nameAr: 'حلاق', nameEn: 'Barber', imageUrl: null },
  workDate: '2027-01-03', calendarDate: '2027-01-04', time: '00:30', dayOffset: 1,
  startDateTime: '2027-01-03T22:30:00Z', endDateTime: '2027-01-03T23:00:00Z', dateSource: 'canonical',
  services: [{ serviceId: 1, nameAr: 'حلاقة شعر', nameEn: 'Hair Cut', price: 200, durationMinutes: 30, snapshotSource: 'booking_detail' }],
  totalDurationMinutes: 30, subtotal: 200, currency: 'EGP',
  notes: 'internal-note', customerPhone: 'fixture-private-phone', canCancel: true,
});
describe('signed member upcoming appointments (fixture only)', () => {
  beforeEach(() => {
    for (const f of Object.values(fake)) f.mockReset();
    fake.session.mockResolvedValue(active);
    fake.enabled.mockReturnValue(false);
    fake.capabilities.mockResolvedValue(new Set());
    fake.rescheduleEnabled.mockReturnValue(false);fake.rescheduleCapabilities.mockResolvedValue(new Set());
    fake.device.mockResolvedValue(device);
    fake.list.mockResolvedValue({ bookings: [], meta: { count: 0, hasMore: false } });
  });
  it('reschedule availability is independent, explicit and only from exact source proof',async()=>{
    fake.rescheduleEnabled.mockReturnValue(true);
    fake.rescheduleCapabilities.mockResolvedValue(new Set([999]));
    fake.list.mockResolvedValue({bookings:[booking('BK-TEST','GLEEM'),{...booking('BK-NEW','CAMP'),bookingId:998}],meta:{count:2,hasMore:false}});
    const res=await ask();expect(res.status).toBe(200);const body=await res.json();
    expect(body.bookings[0]).toMatchObject({canCancel:false,canReschedule:true,actionAvailability:{cancel:'CONTACT_RECEPTION',reschedule:'AVAILABLE'}});
    expect(body.bookings[1]).toMatchObject({canReschedule:false,actionAvailability:{reschedule:'CONTACT_RECEPTION'}});
    expect(fake.capabilities).not.toHaveBeenCalled();
  });
  it('advertises only the exact eligible row when cancellation feature is enabled',async()=>{
    fake.enabled.mockReturnValue(true);
    fake.capabilities.mockResolvedValue(new Set([999]));
    fake.list.mockResolvedValue({bookings:[booking('BK-TEST','GLEEM'),{...booking('BK-OTHER','CAMP'),bookingId:998},{...booking('BK-STALE','GLEEM'),bookingId:997,dateSource:'ambiguous'}],meta:{count:3,hasMore:false}});
    const res=await ask();expect(res.status).toBe(200);const body=await res.json();
    expect(fake.capabilities).toHaveBeenCalledWith(expect.objectContaining({accountId:active.accountId,tenantId:active.tenantId,clientId:7,phone:'01001234567'}),[{bookingId:999,code:'BK-TEST'},{bookingId:998,code:'BK-OTHER'}]);
    expect(body.bookings[0]).toMatchObject({canCancel:true,canReschedule:false,actionAvailability:{cancel:'AVAILABLE',reschedule:'CONTACT_RECEPTION'}});
    expect(body.bookings.slice(1).every((b:{canCancel:boolean})=>!b.canCancel)).toBe(true);
    expect(body.bookings[0]).not.toHaveProperty('bookingId');
  });
  it('refuses callers without the BFF credential before any session/reader access', async () => {
    const res = await ask('Bearer wrong');
    expect(res.status).toBe(401);
    expect(fake.session).not.toHaveBeenCalled();
    expect(fake.list).not.toHaveBeenCalled();
  });
  it('refuses caller-controlled identity selectors', async () => {
    expect((await ask(undefined, '?phone=01000000000&tenant=other')).status).toBe(400);
    expect(fake.session).not.toHaveBeenCalled();
    expect(fake.list).not.toHaveBeenCalled();
  });
  it.each([null, { ...active, linkStatus: 'SUSPENDED' }])('fails closed on missing/suspended sessions', async (session) => {
    fake.session.mockResolvedValue(session);
    expect((await ask()).status).toBe(401);
    expect(fake.list).not.toHaveBeenCalled();
  });
  it.each(['UNLINKED', 'REVIEW_REQUIRED'])('requires an active exact customer link (%s)', async (linkStatus) => {
    fake.session.mockResolvedValue({ ...active, linkStatus, legacyClientId: null });
    const res = await ask();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('ACCOUNT_LINK_REQUIRED');
    expect(fake.list).not.toHaveBeenCalled();
  });
  it('rejects mismatched session device account', async () => {
    fake.device.mockResolvedValue({ ...device, accountId: 'other-account' });
    expect((await ask()).status).toBe(401);
    expect(fake.list).not.toHaveBeenCalled();
  });
  it('lists only session-derived scope and projects both branches with no private data or enabled mutations', async () => {
    fake.list.mockResolvedValue({
      bookings: [booking('BK-AAAA', 'GLEEM'), booking('BK-BBBB', 'CAMP_CAESAR')],
      meta: { count: 2, hasMore: true },
    });
    const res = await ask();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(fake.list).toHaveBeenCalledExactlyOnceWith({
      tenantId: active.tenantId, phone: device.phoneNormalized, memberClientId: 7, limit: 25,
    });
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.bookings.map((b: { branch: { branchCode: string } }) => b.branch.branchCode)).toEqual(['GLEEM', 'CAMP_CAESAR']);
    for (const b of body.bookings) {
      expect(b).not.toHaveProperty('bookingId');
      expect(b).not.toHaveProperty('notes');
      expect(b).not.toHaveProperty('customerPhone');
      expect(b.canCancel).toBe(false);
      expect(b.canReschedule).toBe(false);
      expect(b.dayOffset).toBe(1);
      expect(b.serviceSubtotal).toBe(200);
      expect(b.priceBasis).toBe('BOOKING_SERVICE_SNAPSHOT');
    }
    expect(body.meta).toEqual({ count: 2, hasMore: true });
  });
  it('discards data if the verified member link changes during the read', async () => {
    fake.session.mockResolvedValueOnce(active).mockResolvedValueOnce({ ...active, legacyClientId: 8 });
    fake.list.mockResolvedValue({ bookings: [booking('BK-AAAA', 'GLEEM')], meta: { count: 1, hasMore: false } });
    const res = await ask();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, code: 'SESSION_REQUIRED' });
  });
  it('does not reveal any ambiguous or stale customer link evidence', async () => {
    fake.list.mockRejectedValue(new PublicBookingReadError('BOOKING_NOT_FOUND_OR_UNAUTHORIZED'));
    const res = await ask();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, code: 'ACCOUNT_LINK_REQUIRED' });
  });
  it('returns generic failure if the reader throws', async () => {
    fake.list.mockRejectedValue(new Error('sql-private-detail'));
    const res = await ask();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, code: 'APPOINTMENTS_UNAVAILABLE' });
  });
});
