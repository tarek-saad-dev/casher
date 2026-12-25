import "server-only";
import { getCutClubSession } from "@/lib/cut-club/memberOtp";
import { resolvePublicBookingBranchContext } from "@/lib/booking/publicBookingBranchContext";
import { resolveSelectedBookingServices } from "@/lib/booking/bookingServiceDuration";
import { quoteCart } from "./quote";
import { cutClubVoucherSource, sqlVoucherReader } from "./sources/cutClubVoucher";
import type { DiscountSource, PricedCart, PricingLine } from "./types";
import type { BookingQuoteRequest } from "./bookingQuoteRequest";
export { BookingQuoteError, parseBookingQuoteRequest, type BookingQuoteRequest } from "./bookingQuoteRequest";

/**
 * Rollback switch for the booking pricing engine. When off, the booking flow
 * shows catalog prices only (today's behavior) and nothing is reserved.
 */
export function bookingPricingEngineEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOOKING_PRICING_ENGINE_ENABLED === "true";
}

/** Sources in priority order. A new discount kind is added here, nowhere else. */
export function bookingDiscountSources(): DiscountSource[] {
  return [cutClubVoucherSource(sqlVoucherReader)];
}

/**
 * Price a booking selection for a signed-in CUT CLUB member. Catalog prices are
 * always re-read on the server; the browser never sends a price.
 * Returns null when the session is missing or not linked to a customer.
 */
export async function quoteMemberBooking(sessionToken: unknown, req: BookingQuoteRequest): Promise<PricedCart | null> {
  const member = await getCutClubSession(sessionToken);
  if (!member) return null;
  const clientId = member.linkStatus === "ACTIVE" ? member.legacyClientId : null;
  const branch = await resolvePublicBookingBranchContext({
    branchCode: req.branchCode,
    purpose: "public_booking",
    expectedTenantId: member.tenantId,
  });
  const resolved = await resolveSelectedBookingServices({ branchContext: branch, serviceIds: [...req.serviceIds] });
  const lines: PricingLine[] = resolved.services.map((s, i) => ({
    lineId: String(i),
    proId: s.serviceId,
    qty: 1,
    listPrice: s.price,
    nameAr: s.nameAr,
  }));
  return quoteCart(
    {
      tenantId: member.tenantId,
      branchId: branch.branchId,
      at: req.at ? new Date(req.at) : new Date(),
      clientId,
      lines,
      excludedRefs: req.excludedRefs,
    },
    bookingDiscountSources(),
  );
}

/** Wire shape for the website: no inventory ids beyond the ref the owner already sees. */
export function toBookingQuoteResponse(cart: PricedCart) {
  return {
    ok: true as const,
    engine: cart.engine,
    subtotal: cart.subtotal,
    discount: cart.discount,
    total: cart.total,
    lines: cart.lines.map((l) => ({
      serviceId: l.proId,
      nameAr: l.nameAr ?? null,
      listTotal: l.listTotal,
      finalTotal: l.finalTotal,
      gift: l.gift === true,
      benefits: l.applied.map((a) => ({ ref: a.ref, source: a.sourceId, kind: a.kind, labelAr: a.labelAr, labelEn: a.labelEn ?? null, amount: a.amount, percent: a.percent ?? null })),
      alternatives: l.alternatives.map((a) => ({ ref: a.ref, source: a.sourceId, labelAr: a.labelAr, amount: a.amount })),
    })),
  };
}
