/**
 * /api/pos/cut-club/school — cashier.
 * GET ?clientId=  the selected customer's school, card status and level.
 * GET ?q=&kind=   search schools (to check a walk-in student's card onto one).
 * POST {clientId, lines}  what the school discount gives this cart (read only).
 */
import { NextRequest } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { parseSqlClientId } from '@/lib/referrals/referralPreviewPolicy';
import { quoteAtPos, readMemberStanding, schoolsEnabled, searchSchools } from '@/lib/cut-club/schools/schoolsService';
import { parseLines, reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requirePageAccess('/income/pos'); if (!isAuthResult(auth)) return auth;
  if (!schoolsEnabled()) return reply({ ok: false, code: 'SCHOOLS_DISABLED' }, 404);
  try {
    const p = req.nextUrl.searchParams;
    if (p.has('q')) {
      const k = p.get('kind');
      const list = await searchSchools(auth.tenantId, String(p.get('q') ?? '').slice(0, 80), k === 'SCHOOL' || k === 'UNIVERSITY' ? k : null, 8, true);
      return reply({ ok: true, schools: list.map((s) => ({ id: s.id, kind: s.kind, name: s.name, status: s.status, activeMembers: s.level.activeMembers, percent: s.level.percent })) });
    }
    const clientId = parseSqlClientId(p.get('clientId'));
    if (clientId === null) return reply({ ok: false, code: 'INVALID_CLIENT' }, 400);
    const s = await readMemberStanding(auth.tenantId, clientId);
    return reply({ ok: true, clientId, status: s.status, expiresOn: s.expiresOn,
      school: s.school ? { id: s.school.id, name: s.school.name, kind: s.school.kind, percent: s.school.level.percent, open: s.school.level.open,
        activeMembers: s.school.level.activeMembers, next: s.school.level.next } : null, capEgp: s.capEgp });
  } catch (err) { return schoolFailure(err, 'pos school GET'); }
}

export async function POST(req: NextRequest) {
  const auth = await requirePageAccess('/income/pos'); if (!isAuthResult(auth)) return auth;
  if (!schoolsEnabled()) return reply({ ok: false, code: 'SCHOOLS_DISABLED' }, 404);
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const clientId = parseSqlClientId(String(body?.clientId ?? ''));
    const lines = parseLines(body?.lines);
    if (clientId === null || !lines) return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    return reply({ ok: true, clientId, ...(await quoteAtPos(auth.tenantId, clientId, lines)) });
  } catch (err) { return schoolFailure(err, 'pos school POST'); }
}
