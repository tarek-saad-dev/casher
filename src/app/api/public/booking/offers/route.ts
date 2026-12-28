import { NextRequest, NextResponse } from 'next/server';
import {
  PublicBookingBranchContextError,
  resolvePublicBookingBranchContext,
} from '@/lib/booking/publicBookingBranchContext';
import { extractPublicBranchCode } from '@/lib/branch/bookingQueueOwnership';
import {
  gatePublicBookingRoute,
  finalizePublicBookingError,
  finalizePublicBookingJson,
  publicBookingTenantOptionsResponse,
  requirePublicBookingRouteTenancy,
} from '@/lib/booking/publicBookingRouteGate';
import { bookingOffersEnabled, listPublicBookingEvents, listPublicBookingOffers } from '@/lib/pricing/bookingOffers';

export const runtime = 'nodejs';

export async function OPTIONS(req: NextRequest) {
  return publicBookingTenantOptionsResponse(req, 'services');
}

/**
 * GET /api/public/booking/offers?branchCode=XXX
 * Monthly offers and gifts anyone can see today at this branch, plus timed events of the next two
 * weeks (priced per slot by the page). Empty lists when the switch is off.
 */
export async function GET(req: NextRequest) {
  const { gate, blocked } = gatePublicBookingRoute(req, 'services');
  if (blocked) return blocked;
  try {
    const branchCode = extractPublicBranchCode(new URL(req.url).searchParams);
    const tenancy = await requirePublicBookingRouteTenancy(req, gate, { branchCode });
    if (tenancy instanceof NextResponse) return tenancy;
    if (!bookingOffersEnabled()) return finalizePublicBookingJson(req, gate, { ok: true, offers: [], events: [] });
    let ctx;
    try {
      ctx = await resolvePublicBookingBranchContext({
        branchCode,
        purpose: 'public_booking',
        expectedTenantId: tenancy.tenantId,
      });
    } catch (err) {
      if (err instanceof PublicBookingBranchContextError) return finalizePublicBookingError(req, gate, err.code);
      throw err;
    }
    const [offers, events] = await Promise.all([
      listPublicBookingOffers(ctx.tenantId, ctx.branchId),
      listPublicBookingEvents(ctx.tenantId, ctx.branchId).catch(() => []),
    ]);
    return finalizePublicBookingJson(req, gate, { ok: true, offers, events });
  } catch (err) {
    console.error('[public/booking/offers]', err instanceof Error ? err.message : err);
    // Offers are decoration: never break booking. The website shows catalog prices.
    return finalizePublicBookingJson(req, gate, { ok: true, offers: [], events: [] });
  }
}
