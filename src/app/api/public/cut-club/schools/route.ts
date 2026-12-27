/** GET /api/public/cut-club/schools?q=&kind= — website BFF only. Search schools to join, with their level. */
import { NextRequest } from 'next/server';
import { cutClubTenant, secureBffKey } from '@/lib/cut-club/memberOtp';
import { schoolsEnabled, searchSchools } from '@/lib/cut-club/schools/schoolsService';
import { reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!secureBffKey(req.headers.get('authorization'))) return reply({ ok: false, code: 'UNAUTHORIZED' }, 401);
  if (!schoolsEnabled()) return reply({ ok: false, code: 'SCHOOLS_DISABLED' }, 404);
  try {
    const q = String(req.nextUrl.searchParams.get('q') ?? '').slice(0, 80);
    const k = req.nextUrl.searchParams.get('kind');
    const kind = k === 'SCHOOL' || k === 'UNIVERSITY' ? k : null;
    const schools = await searchSchools(cutClubTenant(), q, kind, 10);
    return reply({ ok: true, schools: schools.map((s) => ({ id: s.id, kind: s.kind, name: s.name, activeMembers: s.level.activeMembers, percent: s.level.percent, open: s.level.open })) });
  } catch (err) { return schoolFailure(err, 'public schools GET'); }
}
