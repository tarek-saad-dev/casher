// GET /api/admin/commerce/products/:id  one listing with sizes and media
// PUT /api/admin/commerce/products/:id  replace the listing (a removed size stops selling online, its row stays)
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { parseListingInput, readListing, saveListing } from '@/lib/commerce/admin.service';
import { CommerceRuleError } from '@/lib/commerce/model';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return json({ ok: false, error: 'رقم غلط' }, 400);
  try {
    const r = await readListing(auth.tenantId, id);
    return r ? json({ ok: true, ...r }) : json({ ok: false, error: 'الصفحة مش موجودة' }, 404);
  } catch (e) {
    console.error('[admin/commerce product GET]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'حصلت مشكلة في المتجر' }, 500);
  }
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return json({ ok: false, error: 'رقم غلط' }, 400);
  try {
    const input = parseListingInput(await req.json().catch(() => null));
    await saveListing(auth.tenantId, auth.userId ?? null, id, input);
    return json({ ok: true, id });
  } catch (e) {
    if (e instanceof CommerceRuleError) return json({ ok: false, code: e.code, error: e.message }, e.status);
    console.error('[admin/commerce product PUT]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'حصلت مشكلة في المتجر' }, 500);
  }
}
