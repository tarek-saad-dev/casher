import { NextRequest } from 'next/server';
import { listStoreProducts } from '@/lib/commerce/catalog.service';
import { openStore, storeError, storeJson } from '@/lib/commerce/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/public/store/products — published store products with sizes, prices and stock per branch. */
export async function GET(req: NextRequest) {
  const ctx = await openStore(req.headers.get('authorization'), 'public/store/products');
  if (!('tenantId' in ctx)) return ctx;
  try {
    const products = await listStoreProducts(ctx.tenantId, ctx.branchIds);
    return storeJson({ ok: true, branchIds: ctx.branchIds, products });
  } catch (e) { return storeError(e, 'products'); }
}
