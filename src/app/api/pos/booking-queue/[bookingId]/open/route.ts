import { NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { getSession } from '@/lib/session';
import { resolveBranchDayAndShiftForWrite, branchErrorResponse } from '@/lib/branch/operationalGates';
import { claimHandoffForPos } from '@/lib/booking/cashierHandoff';
import { ensureCashierHandoffForBooking, readQueueClientExtras } from '@/lib/booking/posBookingQueue';
import { posBookingQueueEnabled } from '@/lib/booking/posBookingQueueShared';
import { bookingDiscountsForClaim } from '@/lib/booking/posHandoffHydration';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ bookingId: string }> };

const ERRORS: Record<string, { status: number; message: string }> = {
  not_found: { status: 404, message: 'الحجز مش موجود في الفرع ده' },
  not_open: { status: 409, message: 'الحجز ده اتلغى أو اتقفل' },
  already_charged: { status: 409, message: 'الحجز ده اتحاسب قبل كده' },
  paid_already: { status: 409, message: 'العميل ده اتعمله فاتورة في نفس اليوم، راجعها قبل ما تحاسب' },
  package: { status: 422, message: 'ده حجز باكيدج، حاسبه من الباكيدجات' },
  no_client: { status: 422, message: 'الحجز من غير عميل، حاسبه يدوي' },
  no_barber: { status: 422, message: 'الحجز من غير حلاق، اختار الحلاق وحاسب يدوي' },
  no_services: { status: 422, message: 'الحجز من غير خدمات، حاسبه يدوي' },
  pending_transfer: { status: 409, message: 'في طلب نقل خدمة لسه مستني قرار، حدده الأول' },
  locked: { status: 409, message: 'الحجز ده مفتوح على جهاز تاني' },
  branch_mismatch: { status: 403, message: 'فرع غير مطابق' },
};

/**
 * POST /api/pos/booking-queue/[bookingId]/open
 * Opens a booking at the POS as a ready cart: the same payload as the barber
 * inbox claim, plus the full customer record and their last payment method.
 * Saving the sale stays on the normal POS path.
 */
export async function POST(_req: Request, { params }: Ctx) {
  const auth = await requirePageAccess('/income/pos');
  if (!isAuthResult(auth)) return auth;
  if (!posBookingQueueEnabled()) return NextResponse.json({ error: 'الخاصية مقفولة' }, { status: 404 });

  try {
    const session = await getSession();
    if (!session?.UserID || !session.TenantId) {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 401 });
    }
    const { bookingId: raw } = await params;
    const bookingId = Number(raw);
    if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
      return NextResponse.json({ error: 'طلب غير صالح' }, { status: 400 });
    }
    const gated = await resolveBranchDayAndShiftForWrite(session.UserID);
    if (!gated.ok) return gated.response;
    const tenantId = String(session.TenantId);

    const ensured = await ensureCashierHandoffForBooking({ bookingId, branchId: gated.branch.branchId, tenantId });
    if (!ensured.ok) {
      const e = ERRORS[ensured.error] ?? ERRORS.not_found!;
      return NextResponse.json({ error: e.message, code: ensured.error }, { status: e.status });
    }

    const result = await claimHandoffForPos({
      handoffId: ensured.handoffId,
      branchId: gated.branch.branchId,
      tenantId,
      userId: session.UserID,
    });
    if (!result.ok) {
      const e = ERRORS[result.error] ?? ERRORS.not_found!;
      return NextResponse.json({ error: e.message, code: result.error }, { status: e.status });
    }

    const discounts = await bookingDiscountsForClaim({
      result,
      tenantId,
      userId: session.UserID,
      logTag: 'api/pos/booking-queue/open',
    });

    let customer = null;
    let preferredPaymentMethodId: number | null = null;
    if (result.client?.ClientID) {
      try {
        const extras = await readQueueClientExtras({ clientId: Number(result.client.ClientID), tenantId });
        customer = extras.customer;
        preferredPaymentMethodId = extras.preferredPaymentMethodId;
      } catch (e) {
        console.error('[api/pos/booking-queue/open] client extras', e instanceof Error ? e.message : 'error');
      }
    }

    return NextResponse.json({ ...result, ...discounts, customer, preferredPaymentMethodId, createdHandoff: ensured.created });
  } catch (err) {
    const mapped = branchErrorResponse(err);
    if (mapped) return mapped;
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/pos/booking-queue/open]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
