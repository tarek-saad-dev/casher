/**
 * Website BFF only: list appointments belonging to the verified, linked member.
 * No caller-supplied identity or guest/phone lookup. Capability hints are read-only.
 */
import { NextRequest, NextResponse } from 'next/server';
import {
  ClubAuthError, getCutClubSession, readCutClubSessionDevice, secureBffKey,
} from '@/lib/cut-club/memberOtp';
import {
  listPublicUpcomingBookings, PublicBookingReadError, type PublicBookingDto,
} from '@/lib/booking/publicBookingReader';

import { normalizePublicBookingPhone } from '@/lib/publicBookingHelpers';
import { memberCancellationCapabilityEnabled, readMemberCancellationCapabilities } from '@/lib/booking/memberBookingCancellationGuard';

import {memberRescheduleCapabilityEnabled,readMemberRescheduleCapabilities} from '@/lib/booking/memberBookingRescheduleCapability';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const privateHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Robots-Tag': 'noindex',
  'X-Content-Type-Options': 'nosniff',
};
const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: privateHeaders });

const sameIdentity = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function memberBooking(b: PublicBookingDto, canCancel: boolean, canReschedule: boolean) {
  // Explicit response projection: do not spread the domain DTO (internal ID,
  // notes and future added domain fields must not reach the web client).
  return {
    code: b.code,
    status: b.status,
    statusLabel: b.statusLabel,
    statusLabelAr: b.statusLabelAr,
    branch: b.branch && {
      branchCode: b.branch.branchCode,
      branchName: b.branch.branchName,
      address: b.branch.address,
      phone: b.branch.phone,
    },
    barber: b.barber && {
      empId: b.barber.empId,
      nameAr: b.barber.nameAr,
      nameEn: b.barber.nameEn,
      imageUrl: b.barber.imageUrl,
    },
    workDate: b.workDate,
    calendarDate: b.calendarDate,
    time: b.time,
    dayOffset: b.dayOffset,
    startDateTime: b.startDateTime,
    endDateTime: b.endDateTime,
    dateSource: b.dateSource,
    services: b.services.map(service => ({
      serviceId: service.serviceId,
      nameAr: service.nameAr,
      nameEn: service.nameEn ?? null,
      price: service.price,
      durationMinutes: service.durationMinutes,
      snapshotSource: service.snapshotSource,
    })),
    totalDurationMinutes: b.totalDurationMinutes,
    serviceSubtotal: b.subtotal,
    currency: b.currency,
    // The reader's subtotal comes from service lines, not a final payment/reward quote.
    priceBasis: b.services.length && b.services.every(s => s.snapshotSource === 'booking_detail')
      ? 'BOOKING_SERVICE_SNAPSHOT' : 'LEGACY_OR_INCOMPLETE',
    // Current signed policy snapshot only. The mutation revalidates inside its transaction.
    canCancel,
    canReschedule,
    actionAvailability: {
      cancel: canCancel ? 'AVAILABLE' : 'CONTACT_RECEPTION',
      reschedule: canReschedule ? 'AVAILABLE' : 'CONTACT_RECEPTION',
    },
  };
}

export async function GET(req: NextRequest) {
  if (!secureBffKey(req.headers.get('authorization'))) return reply({ ok: false, code: 'UNAUTHORIZED' }, 401);
  // No caller-controlled tenant, booking ID or phone selector.
  if (new URL(req.url).search) return reply({ ok: false, code: 'INVALID_REQUEST' }, 400);
  const token = req.headers.get('x-cut-club-session');
  try {
    const session = await getCutClubSession(token);
    if (!session || session.linkStatus === 'SUSPENDED') return reply({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    if (session.linkStatus !== 'ACTIVE' || !Number.isSafeInteger(session.legacyClientId) || !session.legacyClientId || session.legacyClientId <= 0) {
      return reply({ ok: false, code: 'ACCOUNT_LINK_REQUIRED' }, 409);
    }
    const device = await readCutClubSessionDevice(token);
    if (!device || !sameIdentity(device.accountId, session.accountId) || !/^201[0125]\d{8}$/.test(device.phoneNormalized)) {
      return reply({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    }
    const result = await listPublicUpcomingBookings({
      tenantId: session.tenantId,
      phone: device.phoneNormalized,
      memberClientId: session.legacyClientId,
      limit: 25,
    });
    const binding=token ? {sessionToken:token,accountId:session.accountId,tenantId:session.tenantId,
      clientId:session.legacyClientId,phone:normalizePublicBookingPhone(device.phoneNormalized)} : null;
    const selectors=result.bookings.flatMap(b=>b.canCancel && b.dateSource==='canonical' && typeof b.bookingId==='number' ? [{bookingId:b.bookingId,code:b.code}] : []);
    const available=binding && memberCancellationCapabilityEnabled() ? await readMemberCancellationCapabilities(binding,selectors) : new Set<number>();
    const movable=binding && memberRescheduleCapabilityEnabled() ? await readMemberRescheduleCapabilities(binding,selectors) : new Set<number>();
    // Recheck the same bound live session after all reads, before disclosing data.
    const current = await getCutClubSession(token);
    if (!current || current.linkStatus !== 'ACTIVE' ||
        !sameIdentity(current.accountId, session.accountId) ||
        !sameIdentity(current.tenantId, session.tenantId) ||
        current.legacyClientId !== session.legacyClientId) {
      return reply({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    }
    return reply({
      ok: true,
      bookings: result.bookings.map(b=>memberBooking(b,typeof b.bookingId==='number' && available.has(b.bookingId),typeof b.bookingId==='number' && movable.has(b.bookingId))),
      meta: { count: result.bookings.length, hasMore: result.meta.hasMore },
    });
  } catch (err) {
    if (err instanceof ClubAuthError) return reply({ ok: false, code: err.code }, err.status);
    if (err instanceof PublicBookingReadError && err.code === 'BOOKING_NOT_FOUND_OR_UNAUTHORIZED') {
      return reply({ ok: false, code: 'ACCOUNT_LINK_REQUIRED' }, 409);
    }
    // Never return database details, raw identities or booking query data.
    return reply({ ok: false, code: 'APPOINTMENTS_UNAVAILABLE' }, 503);
  }
}
