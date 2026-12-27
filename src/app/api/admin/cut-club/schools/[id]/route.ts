// PATCH /api/admin/cut-club/schools/:id {action: approve|disable|reopen|rename|merge, name?, aliases?, intoId?}
import { NextRequest } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { updateSchoolAdmin } from '@/lib/cut-club/schools/schoolsAdmin';
import { reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requirePageAccess('/admin/cut-club'); if (!isAuthResult(auth)) return auth;
  try {
    const { id } = await ctx.params;
    const schoolId = Number(id);
    if (!Number.isSafeInteger(schoolId) || schoolId <= 0) return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    await updateSchoolAdmin(auth.tenantId, auth.userId, schoolId, body);
    return reply({ ok: true });
  } catch (err) { return schoolFailure(err, 'admin schools PATCH'); }
}
