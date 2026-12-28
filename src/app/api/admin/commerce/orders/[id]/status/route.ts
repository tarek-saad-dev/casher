// POST /api/admin/commerce/orders/:id/status  { to, note }  moves an order; stock follows (see transitionOrder)
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { CommerceRuleError, type OrderStatus } from '@/lib/commerce/model';
import { transitionOrder } from '@/lib/commerce/order.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const id = Number((await params).id);
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!Number.isInteger(id) || id <= 0) return json({ ok: false, error: 'رقم غلط' }, 400);
  try {
    const r = await transitionOrder({ tenantId: auth.tenantId, orderId: id, to: String(b?.to ?? '') as OrderStatus,
      actor: 'STAFF', userId: auth.userId ?? null, note: typeof b?.note === 'string' ? b.note.slice(0, 500) : null });
    return json({ ok: true, ...r });
  } catch (e) {
    if (e instanceof CommerceRuleError) return json({ ok: false, code: e.code, error: e.message }, e.status);
    console.error('[admin/commerce order status]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'حصلت مشكلة في المتجر' }, 500);
  }
}
