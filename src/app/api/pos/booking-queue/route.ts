import { NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { getSession } from '@/lib/session';
import { resolveBranchDayAndShiftForWrite, branchErrorResponse } from '@/lib/branch/operationalGates';
import { listBookingQueueForBranch } from '@/lib/booking/posBookingQueue';
import { posBookingAlertSoundEnabled, posBookingQueueEnabled } from '@/lib/booking/posBookingQueueShared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/pos/booking-queue
 * Bookings of the open-shift branch around now with no sale yet. Read only.
 * Switched off by POS_BOOKING_QUEUE_ENABLED; an empty list keeps the POS as it was.
 * alertSound: the POS rings a door bell for a new booking (POS_BOOKING_ALERT_SOUND_ENABLED, default on).
 */
export async function GET() {
  const auth = await requirePageAccess('/income/pos');
  if (!isAuthResult(auth)) return auth;
  if (!posBookingQueueEnabled()) return NextResponse.json({ enabled: false, items: [] });

  try {
    const session = await getSession();
    if (!session?.UserID || !session.TenantId) {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 401 });
    }
    const gated = await resolveBranchDayAndShiftForWrite(session.UserID);
    if (!gated.ok) return NextResponse.json({ enabled: true, items: [], reason: 'no_open_shift' });
    const items = await listBookingQueueForBranch({
      branchId: gated.branch.branchId,
      tenantId: String(session.TenantId),
      viewerUserId: session.UserID,
    });
    return NextResponse.json({ enabled: true, items, alertSound: posBookingAlertSoundEnabled() });
  } catch (err) {
    if (branchErrorResponse(err)) return NextResponse.json({ enabled: true, items: [], reason: 'no_open_shift' });
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/pos/booking-queue]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
