// PATCH /api/admin/cut-club/passes/:id  { status: ACTIVE | PAUSED | ARCHIVED }
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { CutPassError } from '@/lib/cut-pass/model';
import { setPassProductStatus } from '@/lib/cut-pass/sql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const { id } = await params;
  const productId = /^\d{1,10}$/.test(id) ? Number(id) : NaN;
  if (!Number.isSafeInteger(productId) || productId < 1 || productId > 2147483647) return json({ ok: false, error: 'رقم الكارت غلط' }, 400);
  const body = (await req.json().catch(() => null)) as { status?: unknown } | null;
  try {
    await setPassProductStatus(auth.tenantId, productId, String(body?.status ?? ''), auth.userId ?? null);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof CutPassError) return json({ ok: false, error: err.messageAr }, err.status);
    console.error('[admin/cut-club/passes PATCH]', err instanceof Error ? err.message : err);
    return json({ ok: false, error: 'مقدرناش نحفظ الكارت' }, 500);
  }
}
