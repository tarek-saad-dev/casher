// GET /api/pos/commerce-orders?q=  CUT STORE pickups waiting to be paid at this branch (by order number
// or the last digits of the phone; empty q = all waiting here). Read only; the sale closes the order.
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { listPickupOrdersForPos } from '@/lib/commerce/posPickup.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function GET(req: NextRequest) {
  const auth = await requirePageAccess('/income/pos');
  if (!isAuthResult(auth)) return auth;
  const branchId = Number(auth.activeBranchId);
  if (!Number.isSafeInteger(branchId) || branchId <= 0) return json({ ok: false, error: 'اختار الفرع الأول' }, 400);
  const q = req.nextUrl.searchParams.get('q');
  if (q != null && q.length > 40) return json({ ok: false, error: 'البحث طويل' }, 400);
  try {
    return json({ ok: true, orders: await listPickupOrdersForPos(auth.tenantId, branchId, q) });
  } catch (err) {
    console.error('[api/pos/commerce-orders GET]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نقرا طلبات المتجر' }, 500);
  }
}
