/**
 * GET /api/public/cut-club/store/last-visit — website BFF only. For the signed-in member: the last paid
 * visit (branch, barber, services), the store products the barber used, the barber's tip, and the
 * products the member asked to try at the next visit. Read only; identity comes only from the session.
 */
import { NextRequest } from 'next/server';
import { ClubAuthError, secureBffKey } from '@/lib/cut-club/memberOtp';
import { cutStoreEnabled } from '@/lib/commerce/config';
import { storeJson } from '@/lib/commerce/http';
import { loadMemberLastVisit } from '@/lib/commerce/salon.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!secureBffKey(req.headers.get('authorization'))) return storeJson({ ok: false, code: 'UNAUTHORIZED' }, 401);
  if (!cutStoreEnabled()) return storeJson({ ok: false, code: 'STORE_DISABLED' }, 404);
  try {
    const visit = await loadMemberLastVisit(req.headers.get('x-cut-club-session'));
    if (visit === 'SESSION_REQUIRED') return storeJson({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    return storeJson({ ok: true, visit });
  } catch (err) {
    if (err instanceof ClubAuthError) return storeJson({ ok: false, code: err.code }, err.status);
    console.error('[cut-club store last-visit]', err instanceof Error ? err.message : err);
    return storeJson({ ok: false, code: 'STORE_UNAVAILABLE' }, 503);
  }
}
