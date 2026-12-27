import "server-only";
import { getCutClubSession } from "@/lib/cut-club/memberOtp";
import { resolvePublicBookingBranchContext } from "@/lib/booking/publicBookingBranchContext";
import { resolveSelectedBookingServices } from "@/lib/booking/bookingServiceDuration";
import { quoteCart } from "./quote";
import { cutClubVoucherSource, sqlVoucherReader, voucherRowToCandidate } from "./sources/cutClubVoucher";
import { bookingOfferDiscountSource, bookingOffersEnabled } from "./bookingOffers";
import { cutClubSchoolSource } from "./sources/cutClubSchool";
import { memberSchoolDiscount, schoolsEnabled } from "@/lib/cut-club/schools/schoolsService";
import type { BenefitCandidate, DiscountSource, PricedCart, PricingLine } from "./types";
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
  const sources: DiscountSource[] = [cutClubVoucherSource(sqlVoucherReader)];
  if (bookingOffersEnabled()) sources.push(bookingOfferDiscountSource());
  if (schoolsEnabled()) sources.push(cutClubSchoolSource(({ tenantId, clientId }) => memberSchoolDiscount(tenantId, clientId)));
  return sources;
}

/**
 * Price a booking selection for a signed-in CUT CLUB member. Catalog prices are
 * always re-read on the server; the browser never sends a price.
 * Returns null when the session is missing or not linked to a customer.
 */
export async function quoteMemberBooking(
  sessionToken: unknown,
  req: BookingQuoteRequest,
): Promise<{ cart: PricedCart; perks: BenefitCandidate[] } | null> {
  const member = await getCutClubSession(sessionToken);
  if (!member) return null;
  const clientId = member.linkStatus === "ACTIVE" ? member.legacyClientId : null;
  const branch = await resolvePublicBookingBranchContext({
    branchCode: req.branchCode,
    purpose: "public_booking",
    expectedTenantId: member.tenantId,
  });
  const at = req.at ? new Date(req.at) : new Date();
  // Perks: every service-bound voucher the member can use, so the booking screens
  // can mark any service card before it is picked. One small indexed read.
  const perks: BenefitCandidate[] = clientId
    ? (await sqlVoucherReader({ tenantId: member.tenantId, clientId, proIds: [], bookingId: null }))
        .map((r) => voucherRowToCandidate(r, at)).filter((c): c is BenefitCandidate => c !== null)
    : [];
  if (req.serviceIds.length === 0) {
    return { cart: { lines: [], subtotal: 0, discount: 0, total: 0, cartBenefit: null, reservations: [], engine: "booking-pricing@1" }, perks };
  }
  const resolved = await resolveSelectedBookingServices({ branchContext: branch, serviceIds: [...req.serviceIds] });
  const lines: PricingLine[] = resolved.services.map((s, i) => ({
    lineId: String(i),
    proId: s.serviceId,
    qty: 1,
    listPrice: s.price,
    nameAr: s.nameAr,
  }));
  const cart = await quoteCart(
    {
      tenantId: member.tenantId,
      branchId: branch.branchId,
      at,
      clientId,
      lines,
      excludedRefs: req.excludedRefs,
    },
    bookingDiscountSources(),
  );
  return { cart, perks };
}

/** Wire shape for the website: no inventory ids beyond the ref the owner already sees. */
export function toBookingQuoteResponse(cart: PricedCart, perks: readonly BenefitCandidate[] = []) {
  return {
    ok: true as const,
    perks: perks.slice(0, 50).map((p) => ({
      ref: p.ref, source: p.sourceId, serviceId: p.targetProId ?? null, percent: p.percent ?? null,
      labelAr: p.labelAr, labelEn: p.labelEn ?? null, expiresAt: p.expiresAt ?? null,
    })),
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
