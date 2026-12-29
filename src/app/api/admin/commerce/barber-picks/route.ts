// GET /api/admin/commerce/barber-picks            barbers and their store picks
// PUT /api/admin/commerce/barber-picks { empId, picks: [{ productId, noteAr }] }  replace one barber's picks
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { CommerceRuleError } from '@/lib/commerce/model';
import { parseBarberPicks } from '@/lib/commerce/salon.model';
import { readBarberPicksAdmin, saveBarberPicks } from '@/lib/commerce/salon.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET() {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  try {
    return json({ ok: true, ...(await readBarberPicksAdmin(auth.tenantId)) });
  } catch (e) {
    console.error('[admin/commerce barber-picks GET]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'حصلت مشكلة في المتجر' }, 500);
  }
}

export async function PUT(req: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  try {
    const input = parseBarberPicks(await req.json().catch(() => null));
    return json({ ok: true, ...(await saveBarberPicks({ tenantId: auth.tenantId, userId: auth.userId ?? null, ...input })) });
  } catch (e) {
    if (e instanceof CommerceRuleError) return json({ ok: false, code: e.code, error: e.message }, e.status);
    console.error('[admin/commerce barber-picks PUT]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'حصلت مشكلة في المتجر' }, 500);
  }
}
