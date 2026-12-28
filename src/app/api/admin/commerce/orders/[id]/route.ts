// GET /api/admin/commerce/orders/:id  one online order with its lines and history (read only)
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { readOrderDetail } from '@/lib/commerce/admin.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return json({ ok: false, error: 'رقم غلط' }, 400);
  try {
    const r = await readOrderDetail(auth.tenantId, id);
    return r ? json({ ok: true, ...r }) : json({ ok: false, error: 'الطلب مش موجود' }, 404);
  } catch (e) {
    console.error('[admin/commerce order GET]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'حصلت مشكلة في المتجر' }, 500);
  }
}
