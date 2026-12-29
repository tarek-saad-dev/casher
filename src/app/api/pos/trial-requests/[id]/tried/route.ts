// POST /api/pos/trial-requests/:id/tried { clientId }  the barber let the customer try the product.
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { CommerceRuleError } from '@/lib/commerce/model';
import { markTrialTried } from '@/lib/commerce/salon.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePageAccess('/income/pos');
  if (!isAuthResult(auth)) return auth;
  const branchId = Number(auth.activeBranchId);
  const trialId = Number((await params).id);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const clientId = Number(body?.clientId);
  if (!Number.isSafeInteger(branchId) || branchId <= 0) return json({ ok: false, error: 'اختار الفرع الأول' }, 400);
  if (!Number.isSafeInteger(trialId) || trialId <= 0 || !Number.isSafeInteger(clientId) || clientId <= 0) return json({ ok: false, error: 'طلب غلط' }, 400);
  try {
    return json(await markTrialTried({ tenantId: auth.tenantId, userId: auth.userId ?? null, branchId, trialId, clientId }));
  } catch (e) {
    if (e instanceof CommerceRuleError) return json({ ok: false, code: e.code, error: e.message }, e.status);
    console.error('[api/pos/trial-requests tried]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'مقدرناش نسجل التجربة' }, 500);
  }
}
