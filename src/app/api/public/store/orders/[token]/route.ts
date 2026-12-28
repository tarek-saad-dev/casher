import { NextRequest } from 'next/server';
import { openStore, storeError, storeJson } from '@/lib/commerce/http';
import { getOrderByToken, getOrderIdByToken, transitionOrder } from '@/lib/commerce/order.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/public/store/orders/:token — order tracking through the private order link. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const ctx = await openStore(req.headers.get('authorization'), 'public/store/order');
  if (!('tenantId' in ctx)) return ctx;
  const { token } = await params;
  try {
    const order = await getOrderByToken(ctx.tenantId, token);
    return order ? storeJson({ ok: true, order }) : storeJson({ ok: false, code: 'NOT_FOUND' }, 404);
  } catch (e) { return storeError(e, 'order GET'); }
}

/** DELETE /api/public/store/orders/:token — the customer cancels before the shop confirms. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const ctx = await openStore(req.headers.get('authorization'), 'public/store/order');
  if (!('tenantId' in ctx)) return ctx;
  const { token } = await params;
  try {
    const id = await getOrderIdByToken(ctx.tenantId, token);
    if (id == null) return storeJson({ ok: false, code: 'NOT_FOUND' }, 404);
    await transitionOrder({ tenantId: ctx.tenantId, orderId: id, to: 'CANCELLED', actor: 'CUSTOMER', userId: null, note: 'Cancelled by customer' });
    return storeJson({ ok: true });
  } catch (e) { return storeError(e, 'order DELETE'); }
}
