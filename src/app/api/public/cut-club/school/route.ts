/**
 * /api/public/cut-club/school — website BFF only. The signed-in member's school or university:
 * GET their standing (level, seats, board), POST to pick or name one, DELETE to drop a request
 * the cashier hasn't checked yet. Identity comes only from the session.
 */
import { NextRequest } from 'next/server';
import { secureBffKey } from '@/lib/cut-club/memberOtp';
import { joinSchool, leavePendingSchool, readMemberStanding, schoolsEnabled } from '@/lib/cut-club/schools/schoolsService';
import { memberFromSession, reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function gate(req: NextRequest) {
  if (!secureBffKey(req.headers.get('authorization'))) return { err: reply({ ok: false, code: 'UNAUTHORIZED' }, 401) } as const;
  if (!schoolsEnabled()) return { err: reply({ ok: false, code: 'SCHOOLS_DISABLED' }, 404) } as const;
  const member = await memberFromSession(req.headers.get('x-cut-club-session'));
  if (!member) return { err: reply({ ok: false, code: 'SESSION_REQUIRED' }, 401) } as const;
  return { member } as const;
}

export async function GET(req: NextRequest) {
  try {
    const g = await gate(req); if ('err' in g) return g.err;
    return reply({ ok: true, ...(await readMemberStanding(g.member.tenantId, g.member.clientId)) });
  } catch (err) { return schoolFailure(err, 'public school GET'); }
}

export async function POST(req: NextRequest) {
  try {
    const g = await gate(req); if ('err' in g) return g.err;
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    await joinSchool(g.member.tenantId, g.member.clientId, { schoolId: body.schoolId, name: body.name, kind: body.kind });
    return reply({ ok: true, ...(await readMemberStanding(g.member.tenantId, g.member.clientId)) });
  } catch (err) { return schoolFailure(err, 'public school POST'); }
}

export async function DELETE(req: NextRequest) {
  try {
    const g = await gate(req); if ('err' in g) return g.err;
    await leavePendingSchool(g.member.tenantId, g.member.clientId);
    return reply({ ok: true, ...(await readMemberStanding(g.member.tenantId, g.member.clientId)) });
  } catch (err) { return schoolFailure(err, 'public school DELETE'); }
}
