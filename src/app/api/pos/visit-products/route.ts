// POST /api/pos/visit-products { invId, proIds, tipAr }  store products the barber used on this visit
// and the barber's tip, for a sales invoice of this branch. Replaces what was saved before. No stock moves.
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { CommerceRuleError } from '@/lib/commerce/model';
import { parseVisitProducts } from '@/lib/commerce/salon.model';
import { saveVisitProducts } from '@/lib/commerce/salon.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function POST(req: NextRequest) {
  const auth = await requirePageAccess('/income/pos');
  if (!isAuthResult(auth)) return auth;
  const branchId = Number(auth.activeBranchId);
  if (!Number.isSafeInteger(branchId) || branchId <= 0) return json({ ok: false, error: 'اختار الفرع الأول' }, 400);
  try {
    const input = parseVisitProducts(await req.json().catch(() => null));
    return json({ ok: true, ...(await saveVisitProducts({ tenantId: auth.tenantId, userId: auth.userId ?? null, branchId, ...input })) });
  } catch (e) {
    if (e instanceof CommerceRuleError) return json({ ok: false, code: e.code, error: e.message }, e.status);
    console.error('[api/pos/visit-products]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'مقدرناش نحفظ منتجات الزيارة' }, 500);
  }
}
