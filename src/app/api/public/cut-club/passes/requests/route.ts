/**
 * POST   /api/public/cut-club/passes/requests { passProductId }  the member asks for a card to pay for at the branch.
 * DELETE /api/public/cut-club/passes/requests { requestId }      the member takes back an open request.
 * Website BFF only. No money moves here: the card starts only on the POS invoice that sells it.
 */
import { NextRequest, NextResponse } from 'next/server';
import { ClubAuthError, secureBffKey } from '@/lib/cut-club/memberOtp';
import { CutPassError } from '@/lib/cut-pass/model';
import { cancelPassRequest, requestPass } from '@/lib/cut-pass/member';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };
const respond = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });
const positiveId = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 && n <= 2147483647 ? n : null; };

async function handle(req: NextRequest, run: (session: string | null, id: number) => Promise<unknown>, key: 'passProductId' | 'requestId') {
  if (!secureBffKey(req.headers.get('authorization'))) return respond({ ok: false, code: 'UNAUTHORIZED' }, 401);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const id = positiveId(body?.[key]);
  if (!id) return respond({ ok: false, code: 'INVALID_REQUEST' }, 400);
  try {
    const r = await run(req.headers.get('x-cut-club-session'), id);
    if (r === 'SESSION_REQUIRED') return respond({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    const created = (r as { created?: boolean }).created === true;
    return respond({ ok: true, ...(r as object) }, created ? 201 : 200);
  } catch (err) {
    if (err instanceof ClubAuthError) return respond({ ok: false, code: err.code }, err.status);
    if (err instanceof CutPassError) return respond({ ok: false, code: err.code }, err.status);
    console.error('[cut-club passes requests]', err instanceof Error ? err.message : err);
    return respond({ ok: false, code: 'CUT_PASS_UNAVAILABLE' }, 503);
  }
}

export async function POST(req: NextRequest) { return handle(req, requestPass, 'passProductId'); }
export async function DELETE(req: NextRequest) { return handle(req, cancelPassRequest, 'requestId'); }
