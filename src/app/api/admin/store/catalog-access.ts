import { NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { resolveLegacyBootstrapTenantId } from '@/platform/tenant/legacyBootstrapSeam';

// A page grant alone does not authorize the legacy global catalog.
export async function requireCatalogAccess(): Promise<NextResponse | null> {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  try {
    const owner = await resolveLegacyBootstrapTenantId('legacy-global-data');
    if (typeof auth.tenantId !== 'string' || !owner || auth.tenantId.toLowerCase() !== owner.toLowerCase()) {
      return NextResponse.json({ ok: false, error: 'غير موجود' }, { status: 404 });
    }
    return null;
  } catch {
    return NextResponse.json({ ok: false, error: 'Catalog ownership unavailable' }, { status: 503 });
  }
}

export function validCatalogId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

// No authoritative ServiceID/ProductID ownership mapping was demonstrated by #567.
export function unsupportedCatalogReference(body: Record<string, unknown>): boolean {
  return body.serviceId != null || body.productId != null ||
    body.salonId != null || body.SalonID != null;
}
