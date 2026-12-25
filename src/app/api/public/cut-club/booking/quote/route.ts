import { NextRequest, NextResponse } from "next/server";
import { secureBffKey, ClubAuthError } from "@/lib/cut-club/memberOtp";
import {
  BookingQuoteError,
  bookingPricingEngineEnabled,
  parseBookingQuoteRequest,
  quoteMemberBooking,
  toBookingQuoteResponse,
} from "@/lib/pricing/bookingQuote";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" };
const respond = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

/**
 * Member booking quote (website BFF only): the signed-in customer's own price
 * for the services they picked, with CUT CLUB vouchers applied. Read-only:
 * nothing is reserved here; booking create reserves.
 */
export async function POST(req: NextRequest) {
  if (!secureBffKey(req.headers.get("authorization"))) return respond({ ok: false, code: "UNAUTHORIZED" }, 401);
  if (!bookingPricingEngineEnabled()) return respond({ ok: false, code: "PRICING_DISABLED" }, 404);
  try {
    const body = parseBookingQuoteRequest(await req.json().catch(() => null));
    const quoted = await quoteMemberBooking(req.headers.get("x-cut-club-session"), body);
    if (!quoted) return respond({ ok: false, code: "SESSION_REQUIRED" }, 401);
    return respond(toBookingQuoteResponse(quoted.cart, quoted.perks));
  } catch (err) {
    if (err instanceof BookingQuoteError) return respond({ ok: false, code: err.code }, err.status);
    if (err instanceof ClubAuthError) return respond({ ok: false, code: err.code }, err.status);
    const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
    if (/^(SERVICE_NOT_AVAILABLE_AT_BRANCH|INVALID_SERVICE_IDS|SERVICES_NOT_CONFIGURED|BRANCH_NOT_FOUND|BRANCH_NOT_PUBLIC|BOOKING_DISABLED)$/.test(code))
      return respond({ ok: false, code }, 409);
    return respond({ ok: false, code: "PRICING_UNAVAILABLE" }, 503);
  }
}
