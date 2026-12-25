import { NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { getSession } from '@/lib/session';
import { resolveBranchDayAndShiftForWrite, branchErrorResponse } from '@/lib/branch/operationalGates';
import { claimHandoffForPos } from '@/lib/booking/cashierHandoff';
import { bookingPricingEngineEnabled } from '@/lib/pricing/bookingQuote';
import { readHeldBookingVouchers, type HeldBookingVoucher } from '@/lib/pricing/bookingReservation';
import { bookingOffersForHandoff } from '@/lib/pricing/bookingOfferPos';
import type { PosBookingOffer } from '@/lib/pricing/posBookingOffers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/pos/barber-handoffs/[id]/claim
 * Soft-lock + cart hydration payload. Manual POS path remains independent.
 */
export async function POST(_req: Request, { params }: Ctx) {
  const auth = await requirePageAccess('/income/pos');
  if (!isAuthResult(auth)) return auth;

  try {
    const session = await getSession();
    if (!session?.UserID || !session.TenantId) {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 401 });
    }

    const { id } = await params;
    const handoffId = Number(id);
    if (!Number.isInteger(handoffId) || handoffId <= 0) {
      return NextResponse.json({ error: 'طلب غير صالح' }, { status: 400 });
    }

    const gated = await resolveBranchDayAndShiftForWrite(session.UserID);
    if (!gated.ok) return gated.response;
    const result = await claimHandoffForPos({
      handoffId,
      branchId: gated.branch.branchId,
      tenantId: String(session.TenantId),
      userId: session.UserID,
    });

    if (!result.ok) {
      if (result.error === 'locked') {
        return NextResponse.json(
          { error: 'مفتوح على جهاز آخر', code: 'locked', lockedByUserId: result.lockedByUserId },
          { status: 409 },
        );
      }
      if (result.error === 'branch_mismatch') {
        return NextResponse.json({ error: 'فرع غير مطابق' }, { status: 403 });
      }
      return NextResponse.json({ error: 'الطلب غير موجود' }, { status: 404 });
    }

    // Vouchers the customer chose while booking (CUT CLUB). Read-only here; the
    // POS marks each one used and applies the exact discount the customer saw.
    let bookingVouchers: HeldBookingVoucher[] = [];
    if (bookingPricingEngineEnabled() && result.client?.ClientID && result.bookingId) {
      try {
        bookingVouchers = await readHeldBookingVouchers({
          bookingId: Number(result.bookingId),
          clientId: Number(result.client.ClientID),
          tenantId: String(session.TenantId),
        });
      } catch (e) {
        console.error('[api/pos/barber-handoffs/claim] held vouchers', e instanceof Error ? e.message : 'error');
      }
    }

    // Monthly offers and gifts the booking earns (same engine the customer saw).
    let bookingOffers: PosBookingOffer[] = [];
    if (result.bookingId && Array.isArray(result.lines) && result.lines.length) {
      try {
        bookingOffers = await bookingOffersForHandoff({
          tenantId: String(session.TenantId),
          bookingId: Number(result.bookingId),
          clientId: result.client?.ClientID ? Number(result.client.ClientID) : null,
          lines: result.lines as { ProID: number; SPrice: number; Qty: number }[],
          userId: session.UserID,
        });
      } catch (e) {
        console.error('[api/pos/barber-handoffs/claim] booking offers', e instanceof Error ? e.message : 'error');
      }
    }

    return NextResponse.json({ ...result, bookingVouchers, bookingOffers });
  } catch (err) {
    const mapped = branchErrorResponse(err);
    if (mapped) return mapped;
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/pos/barber-handoffs/claim]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
