// GET /api/admin/commerce/orders?status=PLACED  latest online orders (expired unconfirmed holds are cancelled first)
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { listOrders } from '@/lib/commerce/admin.service';
import { CommerceRuleError } from '@/lib/commerce/model';
import { expireStaleOrders } from '@/lib/commerce/order.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  try {
    await expireStaleOrders(auth.tenantId).catch(() => 0);
    const orders = await listOrders(auth.tenantId, req.nextUrl.searchParams.get('status'));
    return json({ ok: true, orders });
  } catch (e) {
    if (e instanceof CommerceRuleError) return json({ ok: false, code: e.code, error: e.message }, e.status);
    console.error('[admin/commerce orders]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'حصلت مشكلة في المتجر' }, 500);
  }
}
