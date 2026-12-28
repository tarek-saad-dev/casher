import 'server-only';
import { createHash, timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { resolvePublicTenantForBranchId } from '@/lib/booking/publicBookingTenant';
import { cutStoreBranchIds, cutStoreEnabled } from './config';
import { CommerceRuleError } from './model';

export const storeHeaders = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };
export const storeJson = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: storeHeaders });

/** The website's server calls these routes with the shared BFF key; browsers never do. */
export function storeBffKeyOk(received: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  const configured = env.CUT_CLUB_BFF_SHARED_KEY;
  if (!configured || Buffer.byteLength(configured, 'utf8') < 32 || !received?.startsWith('Bearer ')) return false;
  const a = createHash('sha256').update(configured).digest();
  const b = createHash('sha256').update(received.slice(7)).digest();
  return timingSafeEqual(a, b);
}

export type StoreContext = { tenantId: string; branchIds: number[] };

/** Gate for every public store route: switch on, website key valid, tenant known. */
export async function openStore(authorization: string | null, route: string): Promise<StoreContext | NextResponse> {
  if (!cutStoreEnabled()) return storeJson({ ok: false, code: 'STORE_DISABLED' }, 404);
  if (!storeBffKeyOk(authorization)) return storeJson({ ok: false, code: 'UNAUTHORIZED' }, 401);
  const branchIds = cutStoreBranchIds();
  const tenant = await resolvePublicTenantForBranchId(branchIds[0], route);
  if (!tenant?.tenantId) return storeJson({ ok: false, code: 'STORE_UNAVAILABLE' }, 503);
  return { tenantId: tenant.tenantId, branchIds };
}

export function storeError(e: unknown, where: string) {
  if (e instanceof CommerceRuleError) return storeJson({ ok: false, code: e.code, error: e.message }, e.status);
  console.error(`[cut-store ${where}]`, e instanceof Error ? e.message : e);
  return storeJson({ ok: false, code: 'STORE_UNAVAILABLE' }, 503);
}
