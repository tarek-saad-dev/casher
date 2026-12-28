// PUT /api/admin/commerce/stock-holds  { branchId, proId, bucket, qty }  units kept off sale
// (TESTER, INTERNAL_USE, DAMAGED, EXPIRED, QUARANTINE). Absolute count; shelf stock is not changed.
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { setStockHold } from '@/lib/commerce/admin.service';
import { cutStoreBranchIds } from '@/lib/commerce/config';
import { CommerceRuleError, type StockHoldBucket } from '@/lib/commerce/model';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { 'Cache-Control': 'no-store' } });

export async function PUT(req: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  try {
    await setStockHold({ tenantId: auth.tenantId, branchId: Number(b?.branchId), proId: Number(b?.proId),
      bucket: String(b?.bucket ?? '') as StockHoldBucket, qty: Number(b?.qty), userId: auth.userId ?? null, allowedBranchIds: cutStoreBranchIds() });
    return json({ ok: true });
  } catch (e) {
    if (e instanceof CommerceRuleError) return json({ ok: false, code: e.code, error: e.message }, e.status);
    console.error('[admin/commerce stock-holds]', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'حصلت مشكلة في المتجر' }, 500);
  }
}
