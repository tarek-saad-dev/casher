// GET /api/admin/cut-club/schools  schools with members and discount given, settings, services and cashier checks
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { readSchoolsAdmin } from '@/lib/cut-club/schools/schoolsAdmin';
import { schoolsEnabled } from '@/lib/cut-club/schools/schoolsService';
import { reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const auth = await requirePageAccess('/admin/cut-club'); if (!isAuthResult(auth)) return auth;
  try {
    return reply({ ok: true, enabled: schoolsEnabled(), ...(await readSchoolsAdmin(auth.tenantId)) });
  } catch (err) { return schoolFailure(err, 'admin schools GET'); }
}
