// ============================================
// GET /api/admin/store/stats
// Admin Store Statistics
// ============================================

import { NextResponse } from "next/server";
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { resolveLegacyBootstrapTenantId } from "@/platform/tenant/legacyBootstrapSeam";
import { getStoreStats } from "@/lib/store/store.service";

export const runtime = "nodejs";

export async function GET() {
  const __auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(__auth)) return __auth;

  try {
    // The legacy global catalog is reserved for the named bootstrap tenant.
    const owner = await resolveLegacyBootstrapTenantId('legacy-global-data');
    if (__auth.tenantId.toLowerCase() !== owner.toLowerCase()) {
      return NextResponse.json({ ok: false, error: 'غير موجود' }, { status: 404 });
    }
    const stats = await getStoreStats(__auth.tenantId);
    return NextResponse.json({ ok: true, stats });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[admin/store/stats GET] error:", message);
    return NextResponse.json({ ok: false, error: "Failed to load stats" }, { status: 500 });
  }
}
