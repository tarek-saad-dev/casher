/** POST /api/pos/cut-club/school/claim {clientId, lines} — hold today's school discount for this invoice. */
import { NextRequest } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { parseSqlClientId } from '@/lib/referrals/referralPreviewPolicy';
import { claimAtPos, schoolsEnabled } from '@/lib/cut-club/schools/schoolsService';
import { parseLines, reply, schoolFailure } from '@/lib/cut-club/schools/schoolsHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const auth = await requirePageAccess('/income/pos'); if (!isAuthResult(auth)) return auth;
  if (!schoolsEnabled()) return reply({ ok: false, code: 'SCHOOLS_DISABLED' }, 404);
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const clientId = parseSqlClientId(String(body?.clientId ?? ''));
    const lines = parseLines(body?.lines);
    if (clientId === null || !lines) return reply({ ok: false, code: 'BAD_REQUEST' }, 400);
    const r = await claimAtPos({ tenantId: auth.tenantId, userId: auth.userId, branchId: auth.activeBranchId ?? null, clientId, lines });
    return reply({ ok: true, clientId, useId: r.useId, school: { id: r.school.id, name: r.school.name, kind: r.school.kind, percent: r.school.percent }, choice: r.choice });
  } catch (err) { return schoolFailure(err, 'pos school claim'); }
}
