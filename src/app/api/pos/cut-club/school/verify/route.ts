/** POST /api/pos/cut-club/school/verify {clientId, cardNumber, schoolId?} — the cashier saw the student card. */
import { NextRequest } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { parseSqlClientId } from '@/lib/referrals/referralPreviewPolicy';
import { readMemberStanding, schoolsEnabled, verifyAtPos } from '@/lib/cut-club/schools/schoolsService';
import { reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const auth = await requirePageAccess('/income/pos'); if (!isAuthResult(auth)) return auth;
  if (!schoolsEnabled()) return reply({ ok: false, code: 'SCHOOLS_DISABLED' }, 404);
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const clientId = parseSqlClientId(String(body?.clientId ?? ''));
    if (clientId === null) return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    const r = await verifyAtPos({ tenantId: auth.tenantId, userId: auth.userId, branchId: auth.activeBranchId ?? null, clientId, cardNumber: body?.cardNumber, schoolId: body?.schoolId });
    const s = await readMemberStanding(auth.tenantId, clientId);
    return reply({ ok: true, clientId, expiresOn: r.expiresOn, levelUp: r.levelUp,
      school: s.school ? { id: s.school.id, name: s.school.name, kind: s.school.kind, percent: s.school.level.percent, open: s.school.level.open, activeMembers: s.school.level.activeMembers, next: s.school.level.next } : null });
  } catch (err) { return schoolFailure(err, 'pos school verify'); }
}
