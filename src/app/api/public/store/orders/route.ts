import { NextRequest } from 'next/server';
import { openStore, storeError, storeJson } from '@/lib/commerce/http';
import { createOrder, expireStaleOrders, parseCreateOrderInput } from '@/lib/commerce/order.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/public/store/orders — guest checkout. Prices and stock come from the cashier only;
 * stock is reserved under the shelf-row lock so the last unit goes to one order.
 * Same idempotencyKey twice returns the first order. Pay at branch or cash on delivery only.
 */
export async function POST(req: NextRequest) {
  const ctx = await openStore(req.headers.get('authorization'), 'public/store/orders');
  if (!('tenantId' in ctx)) return ctx;
  try {
    const input = parseCreateOrderInput(await req.json().catch(() => null));
    await expireStaleOrders(ctx.tenantId, 20).catch(() => 0);
    const order = await createOrder(ctx.tenantId, ctx.branchIds, input);
    return storeJson({ ok: true, order }, order.replay ? 200 : 201);
  } catch (e) { return storeError(e, 'orders POST'); }
}
