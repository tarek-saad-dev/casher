// PATCH /api/admin/offers/booking/:id  update an offer (including pause, activate, end)
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { parseBookingOfferInput } from '@/lib/pricing/bookingOfferAdmin';
import { bookingOfferEventsEnabled } from '@/lib/pricing/sources/bookingOfferSql';
import { saveBookingOffer } from '@/lib/pricing/bookingOfferAdminSql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const { id } = await params;
  const offerId = /^\d{1,10}$/.test(id) ? Number(id) : NaN;
  if (!Number.isSafeInteger(offerId) || offerId < 1 || offerId > 2147483647) return json({ ok: false, error: 'رقم العرض غلط' }, 400);
  const parsed = parseBookingOfferInput(await req.json().catch(() => null), { events: bookingOfferEventsEnabled() });
  if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);
  try {
    const r = await saveBookingOffer(auth.tenantId, auth.userId, parsed.value, offerId);
    return r.ok ? json({ ok: true, id: r.id }) : json({ ok: false, error: r.error }, r.status);
  } catch (err) {
    console.error('[admin/offers/booking PATCH]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نحفظ العرض' }, 500);
  }
}
