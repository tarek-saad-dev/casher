import { NextRequest } from 'next/server';
import { getStoreProduct } from '@/lib/commerce/catalog.service';
import { openStore, storeError, storeJson } from '@/lib/commerce/http';
import { isValidSlug } from '@/lib/commerce/model';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/public/store/products/:slug — one product page. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const ctx = await openStore(req.headers.get('authorization'), 'public/store/product');
  if (!('tenantId' in ctx)) return ctx;
  const { slug } = await params;
  if (!isValidSlug(slug)) return storeJson({ ok: false, code: 'NOT_FOUND' }, 404);
  try {
    const product = await getStoreProduct(ctx.tenantId, slug, ctx.branchIds);
    return product ? storeJson({ ok: true, branchIds: ctx.branchIds, product }) : storeJson({ ok: false, code: 'NOT_FOUND' }, 404);
  } catch (e) { return storeError(e, 'product'); }
}
