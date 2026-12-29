/**
 * POST /api/public/cut-club/store/trials { slug } — website BFF only. The signed-in member asks to try
 * a store product at the next visit («جرّبه في زيارتك الجاية»). One open request per product.
 */
import { NextRequest } from 'next/server';
import { ClubAuthError, secureBffKey } from '@/lib/cut-club/memberOtp';
import { cutStoreEnabled } from '@/lib/commerce/config';
import { storeError, storeJson } from '@/lib/commerce/http';
import { isValidSlug } from '@/lib/commerce/model';
import { requestTrial } from '@/lib/commerce/salon.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!secureBffKey(req.headers.get('authorization'))) return storeJson({ ok: false, code: 'UNAUTHORIZED' }, 401);
  if (!cutStoreEnabled()) return storeJson({ ok: false, code: 'STORE_DISABLED' }, 404);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const slug = String(body?.slug ?? '').trim().toLowerCase();
  if (!isValidSlug(slug)) return storeJson({ ok: false, code: 'SLUG_INVALID' }, 400);
  try {
    const r = await requestTrial(req.headers.get('x-cut-club-session'), slug);
    if (r === 'SESSION_REQUIRED') return storeJson({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    return storeJson({ ok: true, ...r }, r.created ? 201 : 200);
  } catch (err) {
    if (err instanceof ClubAuthError) return storeJson({ ok: false, code: err.code }, err.status);
    return storeError(err, 'trials');
  }
}
