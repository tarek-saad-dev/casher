// GET  /api/admin/commerce/products  store listings + every retail product with stock per branch (setup view)
// POST /api/admin/commerce/products  create a store listing (sizes point at cashier products)
// Writes only CUT STORE tables. Customers see nothing until CUT_STORE_ENABLED is on and a listing is PUBLISHED.
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { cutStoreBranchIds, cutStoreEnabled } from '@/lib/commerce/config';
import { parseListingInput, readCommerceAdmin, readStoreBranches, saveListing } from '@/lib/commerce/admin.service';
import { CommerceRuleError } from '@/lib/commerce/model';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (e: unknown, where: string) => {
  if (e instanceof CommerceRuleError) return json({ ok: false, code: e.code, error: e.message }, e.status);
  console.error(`[admin/commerce ${where}]`, e instanceof Error ? e.message : e);
  return json({ ok: false, error: 'حصلت مشكلة في المتجر' }, 500);
};

export async function GET() {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  try {
    const ids = cutStoreBranchIds();
    const [view, branches] = await Promise.all([readCommerceAdmin(auth.tenantId, ids), readStoreBranches(auth.tenantId, ids)]);
    return json({ ok: true, enabled: cutStoreEnabled(), branches, ...view });
  }
  catch (e) { return fail(e, 'products GET'); }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  try {
    const input = parseListingInput(await req.json().catch(() => null));
    return json({ ok: true, id: await saveListing(auth.tenantId, auth.userId ?? null, null, input) }, 201);
  } catch (e) { return fail(e, 'products POST'); }
}
