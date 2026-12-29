/**
 * /api/public/cut-club/crew — website BFF only. University crews:
 * GET ?code= what an invite link opens (no session needed; first names only),
 * POST {action:'create', crewName, university} or {action:'join', code} for the signed-in member,
 * DELETE {memberId} the founder frees a seat a friend never had checked.
 */
import { NextRequest } from 'next/server';
import { cutClubTenant, secureBffKey } from '@/lib/cut-club/memberOtp';
import { createCrew, crewPreview, joinCrew, readMemberStanding, removeCrewMember, schoolsEnabled } from '@/lib/cut-club/schools/schoolsService';
import { memberFromSession, reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function open(req: NextRequest) {
  if (!secureBffKey(req.headers.get('authorization'))) return reply({ ok: false, code: 'UNAUTHORIZED' }, 401);
  if (!schoolsEnabled()) return reply({ ok: false, code: 'SCHOOLS_DISABLED' }, 404);
  return null;
}

export async function GET(req: NextRequest) {
  try {
    const no = open(req); if (no) return no;
    return reply({ ok: true, crew: await crewPreview(cutClubTenant(), req.nextUrl.searchParams.get('code')) });
  } catch (err) { return schoolFailure(err, 'public crew GET'); }
}

export async function POST(req: NextRequest) {
  try {
    const no = open(req); if (no) return no;
    const member = await memberFromSession(req.headers.get('x-cut-club-session'));
    if (!member) return reply({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    if (body.action === 'create') await createCrew(member.tenantId, member.clientId, { crewName: body.crewName, university: body.university });
    else if (body.action === 'join') await joinCrew(member.tenantId, member.clientId, body.code);
    else return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    return reply({ ok: true, ...(await readMemberStanding(member.tenantId, member.clientId)) });
  } catch (err) { return schoolFailure(err, 'public crew POST'); }
}

export async function DELETE(req: NextRequest) {
  try {
    const no = open(req); if (no) return no;
    const member = await memberFromSession(req.headers.get('x-cut-club-session'));
    if (!member) return reply({ ok: false, code: 'SESSION_REQUIRED' }, 401);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    await removeCrewMember(member.tenantId, member.clientId, body?.memberId);
    return reply({ ok: true, ...(await readMemberStanding(member.tenantId, member.clientId)) });
  } catch (err) { return schoolFailure(err, 'public crew DELETE'); }
}
