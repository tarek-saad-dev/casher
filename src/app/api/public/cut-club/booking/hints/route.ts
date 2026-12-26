/**
 * GET /api/public/cut-club/booking/hints — website BFF only. For the signed-in
 * member: last paid visit (to rebook it in one tap) and vouchers that run out
 * within 7 days. Read-only; identity comes only from the session.
 */
import { NextRequest, NextResponse } from 'next/server';
import { ClubAuthError, secureBffKey } from '@/lib/cut-club/memberOtp';
import { loadMemberBookingHints, memberBookingHintsEnabled } from '@/lib/booking/memberBookingHints';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };
const reply = (value: unknown, status = 200) => NextResponse.json(value, { status, headers });

export async function GET(req: NextRequest) {
  if (!secureBffKey(req.headers.get('authorization'))) return reply({ ok: false, code: 'UNAUTHORIZED' }, 401);
  if (!memberBookingHintsEnabled()) return reply({ ok: false, code: 'HINTS_DISABLED' }, 404);
  try {
    const hints = await loadMemberBookingHints(req.headers.get('x-cut-club-session'));
    if (!hints) return reply({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    return reply({ ok: true, ...hints });
  } catch (err) {
    if (err instanceof ClubAuthError) return reply({ ok: false, code: err.code }, err.status);
    console.error('[booking hints]', err);
    return reply({ ok: false, code: 'HINTS_UNAVAILABLE' }, 503);
  }
}
