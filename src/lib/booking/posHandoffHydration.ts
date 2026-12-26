import 'server-only';
import type { ClaimHandoffResult } from '@/lib/booking/cashierHandoff';
import { bookingPricingEngineEnabled } from '@/lib/pricing/bookingQuote';
import { readHeldBookingVouchers, type HeldBookingVoucher } from '@/lib/pricing/bookingReservation';
import { bookingOffersForHandoff } from '@/lib/pricing/bookingOfferPos';
import type { PosBookingOffer } from '@/lib/pricing/posBookingOffers';

type ClaimedHandoff = Extract<ClaimHandoffResult, { ok: true }>;

/**
 * Discounts a claimed booking earns at the POS: vouchers the customer chose
 * while booking (CUT CLUB) and monthly offers/gifts. Shared by the barber inbox
 * claim and the bookings queue, so both open the same invoice.
 */
export async function bookingDiscountsForClaim(input: {
  result: ClaimedHandoff;
  tenantId: string;
  userId: number;
  logTag: string;
}): Promise<{ bookingVouchers: HeldBookingVoucher[]; bookingOffers: PosBookingOffer[] }> {
  const { result, tenantId, userId, logTag } = input;
  let bookingVouchers: HeldBookingVoucher[] = [];
  if (bookingPricingEngineEnabled() && result.client?.ClientID && result.bookingId) {
    try {
      bookingVouchers = await readHeldBookingVouchers({
        bookingId: Number(result.bookingId),
        clientId: Number(result.client.ClientID),
        tenantId,
      });
    } catch (e) {
      console.error(`[${logTag}] held vouchers`, e instanceof Error ? e.message : 'error');
    }
  }

  let bookingOffers: PosBookingOffer[] = [];
  if (result.bookingId && Array.isArray(result.lines) && result.lines.length) {
    try {
      bookingOffers = await bookingOffersForHandoff({
        tenantId,
        bookingId: Number(result.bookingId),
        clientId: result.client?.ClientID ? Number(result.client.ClientID) : null,
        lines: result.lines as { ProID: number; SPrice: number; Qty: number }[],
        userId,
      });
    } catch (e) {
      console.error(`[${logTag}] booking offers`, e instanceof Error ? e.message : 'error');
    }
  }
  return { bookingVouchers, bookingOffers };
}
