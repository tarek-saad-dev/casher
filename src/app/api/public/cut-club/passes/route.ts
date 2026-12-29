/**
 * GET /api/public/cut-club/passes — website BFF only. The CUT PASS cards on offer, with what's on each and
 * the saving, and the signed-in member's own cards with visits left. Read only; identity comes only from
 * the CUT CLUB session, never from the caller.
 */
import { NextRequest, NextResponse } from 'next/server';
import { ClubAuthError, secureBffKey } from '@/lib/cut-club/memberOtp';
import { loadMemberPasses } from '@/lib/cut-pass/member';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };
const respond = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

export async function GET(req: NextRequest) {
  if (!secureBffKey(req.headers.get('authorization'))) return respond({ ok: false, code: 'UNAUTHORIZED' }, 401);
  try {
    const view = await loadMemberPasses(req.headers.get('x-cut-club-session'));
    if (view === 'SESSION_REQUIRED') return respond({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    return respond({ ok: true, ...view });
  } catch (err) {
    if (err instanceof ClubAuthError) return respond({ ok: false, code: err.code }, err.status);
    console.error('[cut-club passes GET]', err instanceof Error ? err.message : err);
    return respond({ ok: false, code: 'CUT_PASS_UNAVAILABLE' }, 503);
  }
}
