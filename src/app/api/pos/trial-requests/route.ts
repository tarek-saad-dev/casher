// GET /api/pos/trial-requests?clientId=  products this customer asked to try at the visit («جرّبه في زيارتك الجاية»).
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { listTrialsForClient } from '@/lib/commerce/salon.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function GET(req: NextRequest) {
  const auth = await requirePageAccess('/income/pos');
  if (!isAuthResult(auth)) return auth;
  const clientId = Number(req.nextUrl.searchParams.get('clientId'));
  if (!Number.isSafeInteger(clientId) || clientId <= 0) return json({ ok: false, error: 'عميل غلط' }, 400);
  try {
    return json({ ok: true, trials: await listTrialsForClient(auth.tenantId, clientId) });
  } catch (e) {
    console.error('[api/pos/trial-requests]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'مقدرناش نقرا طلبات التجربة' }, 500);
  }
}
