// GET /api/pos/cut-pass?clientId=  the customer's CUT PASS cards with the visits left, and which
// catalog services sell a card at this branch. Read only.
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { readPosCutPassState } from '@/lib/cut-pass/sql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function GET(req: NextRequest) {
  const auth = await requirePageAccess('/income/pos');
  if (!isAuthResult(auth)) return auth;
  const raw = req.nextUrl.searchParams.get('clientId');
  const clientId = raw && /^\d{1,10}$/.test(raw) ? Number(raw) : null;
  if (raw && (clientId === null || clientId < 1 || clientId > 2147483647)) return json({ ok: false, error: 'رقم العميل غلط' }, 400);
  const branchId = Number(auth.activeBranchId);
  if (!Number.isSafeInteger(branchId) || branchId <= 0) return json({ ok: false, error: 'اختار الفرع الأول' }, 400);
  try {
    const state = await readPosCutPassState(auth.tenantId, branchId, clientId);
    return json({ ok: true, ...state });
  } catch (err) {
    console.error('[api/pos/cut-pass GET]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نقرا كروت العميل' }, 500);
  }
}
