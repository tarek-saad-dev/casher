/** POST /api/pos/cut-club/school/release — the cashier took the school discount off before saving; frees an unused hold. */
import { NextRequest } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { parseSqlClientId } from '@/lib/referrals/referralPreviewPolicy';
import { releaseAtPos, schoolsEnabled } from '@/lib/cut-club/schools/schoolsService';
import { reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const auth = await requirePageAccess('/income/pos'); if (!isAuthResult(auth)) return auth;
  if (!schoolsEnabled()) return reply({ ok: false, code: 'SCHOOLS_DISABLED' }, 404);
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const clientId = parseSqlClientId(String(body?.clientId ?? ''));
    const useId = Number(body?.useId);
    if (clientId === null || !Number.isSafeInteger(useId) || useId <= 0) return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    return reply({ ok: true, released: await releaseAtPos(auth.tenantId, clientId, useId) });
  } catch (err) { return schoolFailure(err, 'pos school release'); }
}
