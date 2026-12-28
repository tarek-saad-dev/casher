// GET  /api/admin/cut-club/passes  CUT PASS cards, the open balance and the catalog for the form
// POST /api/admin/cut-club/passes  create a card (it starts paused; the POS sells it only when ACTIVE and CUT_PASS_ENABLED is on)
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { CutPassError, parsePassProductInput } from '@/lib/cut-pass/model';
import { createPassProduct, cutPassEnabled, listPassProducts, readCutPassLiability, readPassAdminCatalog } from '@/lib/cut-pass/sql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET() {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  try {
    const [products, liability, catalog] = await Promise.all([
      listPassProducts(auth.tenantId), readCutPassLiability(auth.tenantId), readPassAdminCatalog(auth.tenantId),
    ]);
    return json({ ok: true, enabled: cutPassEnabled(), products, liability, ...catalog });
  } catch (err) {
    console.error('[admin/cut-club/passes GET]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نقرا الكروت' }, 500);
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  try {
    const input = parsePassProductInput(await req.json().catch(() => null));
    const id = await createPassProduct(auth.tenantId, input, auth.userId ?? null);
    return json({ ok: true, id });
  } catch (err) {
    if (err instanceof CutPassError) return json({ ok: false, error: err.messageAr }, err.status);
    console.error('[admin/cut-club/passes POST]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نحفظ الكارت' }, 500);
  }
}
