import { NextRequest } from 'next/server';
import { openStore, storeError, storeJson } from '@/lib/commerce/http';
import { listPublicBarberPicks } from '@/lib/commerce/salon.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/public/store/picks — the published store products each barber recommends. */
export async function GET(req: NextRequest) {
  const ctx = await openStore(req.headers.get('authorization'), 'public/store/picks');
  if (!('tenantId' in ctx)) return ctx;
  try {
    return storeJson({ ok: true, barbers: await listPublicBarberPicks(ctx.tenantId, ctx.branchIds) });
  } catch (e) { return storeError(e, 'picks'); }
}
