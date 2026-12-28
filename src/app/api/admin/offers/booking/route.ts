// GET  /api/admin/offers/booking  offers with uses, services and branches for the form
// POST /api/admin/offers/booking  create an offer (it reaches customers only when ACTIVE and BOOKING_OFFERS_ENABLED is on)
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { bookingOffersEnabled } from '@/lib/pricing/bookingOffers';
import { parseBookingOfferInput } from '@/lib/pricing/bookingOfferAdmin';
import { bookingOfferEventsEnabled } from '@/lib/pricing/sources/bookingOfferSql';
import { readBookingOffersAdmin, saveBookingOffer } from '@/lib/pricing/bookingOfferAdminSql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET() {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  try {
    const view = await readBookingOffersAdmin(auth.tenantId);
    return json({ ok: true, enabled: bookingOffersEnabled(), ...view });
  } catch (err) {
    console.error('[admin/offers/booking GET]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نقرا العروض' }, 500);
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const parsed = parseBookingOfferInput(await req.json().catch(() => null), { events: bookingOfferEventsEnabled() });
  if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);
  try {
    const r = await saveBookingOffer(auth.tenantId, auth.userId, parsed.value);
    return r.ok ? json({ ok: true, id: r.id }) : json({ ok: false, error: r.error }, r.status);
  } catch (err) {
    console.error('[admin/offers/booking POST]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نحفظ العرض' }, 500);
  }
}
