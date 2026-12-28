// PUT /api/admin/cut-club/schools/settings  levels, caps, services with floor prices, active window, limits
import { NextRequest } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { saveSchoolConfig } from '@/lib/cut-club/schools/schoolsService';
import { reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PUT(req: NextRequest) {
  const auth = await requirePageAccess('/admin/cut-club'); if (!isAuthResult(auth)) return auth;
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    return reply({ ok: true, config: await saveSchoolConfig(auth.tenantId, auth.userId, body) });
  } catch (err) { return schoolFailure(err, 'admin schools settings'); }
}
