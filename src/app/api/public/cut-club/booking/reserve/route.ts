import { NextRequest, NextResponse } from "next/server";
import { secureBffKey, ClubAuthError } from "@/lib/cut-club/memberOtp";
import { bookingPricingEngineEnabled, toBookingQuoteResponse } from "@/lib/pricing/bookingQuote";
import { BookingQuoteError } from "@/lib/pricing/bookingQuoteRequest";
import { parseReserveRequest, reserveMemberBookingVouchers } from "@/lib/pricing/bookingReservation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" };
const respond = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

/** Hold the member's vouchers for their own just-made booking (website BFF only). */
export async function POST(req: NextRequest) {
  if (!secureBffKey(req.headers.get("authorization"))) return respond({ ok: false, code: "UNAUTHORIZED" }, 401);
  if (!bookingPricingEngineEnabled()) return respond({ ok: false, code: "PRICING_DISABLED" }, 404);
  try {
    const body = parseReserveRequest(await req.json().catch(() => null));
    const cart = await reserveMemberBookingVouchers(req.headers.get("x-cut-club-session"), body);
    if (!cart) return respond({ ok: false, code: "SESSION_REQUIRED" }, 401);
    return respond(toBookingQuoteResponse(cart));
  } catch (err) {
    if (err instanceof BookingQuoteError) return respond({ ok: false, code: err.code }, err.status);
    if (err instanceof ClubAuthError) return respond({ ok: false, code: err.code }, err.status);
    console.error("[cut-club/booking/reserve]", err instanceof Error ? err.message : "error");
    return respond({ ok: false, code: "PRICING_UNAVAILABLE" }, 503);
  }
}
