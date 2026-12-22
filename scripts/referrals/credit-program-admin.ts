#!/usr/bin/env npx tsx
/**
 * Creates and approves the owner-approved CUT CLUB referral credit program through the app's own
 * admin API, as a real admin user, over loopback on the VPS. Same bridge as agent tools: resolve a
 * real user and branch, mint an ordinary session with the app's own signer, call the route, which
 * runs every check it runs for a browser (admin level, tenant, branch, subscription).
 *
 *   --mode=list-admins                 read only: active admin users (id and user name)
 *   --mode=apply --run-as=<UserID>     create the draft and approve it, idempotent by name
 *
 * The program values are fixed here (owner approval, 2026-12-22): friend 50% off the first visit,
 * 50 EGP credit to the code owner per referred friend's first paid invoice, all branches and
 * services, new customers only, no end date. Nothing else can be passed in.
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
const moduleWithLoad = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const originalModuleLoad = moduleWithLoad._load;
moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalModuleLoad.call(moduleWithLoad, request, parent, isMain);
};

export const PROGRAM_NAME = 'CUT CLUB referral credit 50 EGP';
export const PROGRAM_RULES = {
  priority: 100, startsAtUtc: null, endsAtUtc: null, timeZone: 'Africa/Cairo',
  inviteeAudience: 'NEW', inactiveDays: 90, referrerSegments: [], inviteeSegments: [],
  branchIds: [], serviceIds: [], minimumInvoiceMinor: 1, friendDiscountBps: 5000,
  reward: { kind: 'PER_REFERRAL', unit: 'CREDIT_MINOR', amount: 5000 },
} as const;
const ORIGIN = 'http://localhost:3000';

function arg(name: string) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3).trim() : undefined;
}
function fail(message: string): never {
  console.error(`STOP: ${message}`);
  process.exit(1);
}

async function main() {
  const mode = arg('mode');
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    if (mode === 'list-admins') {
      const r = await pool.request().query(
        `SELECT UserID, UserName FROM dbo.TblUser WHERE LOWER(LTRIM(RTRIM(ISNULL(UserLevel,N''))))=N'admin' AND ISNULL(isDeleted,0)=0 ORDER BY UserID;`,
      );
      for (const row of r.recordset) console.log(`ADMIN ${row.UserID} ${row.UserName}`);
      return;
    }
    if (mode !== 'apply') fail('mode must be list-admins or apply');
    const runAs = Number(arg('run-as'));
    if (!Number.isSafeInteger(runAs) || runAs < 1) fail('run-as must be a user id');
    const tenantId = String(process.env.CUT_CLUB_AUTH_TENANT_ID ?? '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) fail('CUT_CLUB_AUTH_TENANT_ID is not set');
    const branch = await pool.request().input('tenant', sql.UniqueIdentifier, tenantId).query(
      `SELECT TOP(1) LegacyBranchId FROM dbo.Location WHERE TenantId=@tenant AND Status=N'active' AND LegacyBranchId IS NOT NULL ORDER BY LegacyBranchId;`,
    );
    const branchId = Number(branch.recordset[0]?.LegacyBranchId);
    if (!Number.isSafeInteger(branchId) || branchId < 1) fail('no active branch for the tenant');

    const { resolveServiceIdentity, mintServiceSessionCookie } = await import('../../src/modules/agent-tools/service/identity');
    const who = await resolveServiceIdentity({ runAsUserId: runAs, branchId, tenantId });
    if (!who.ok) fail(`identity refused: ${who.code}`);
    if (who.identity.userLevel !== 'admin') fail('run-as user is not an admin');
    const cookie = mintServiceSessionCookie({ identity: who.identity, tenantId: who.tenantId, membershipId: who.membershipId, branchId: who.branchId, branchCode: who.branchCode });
    console.log(`Acting as admin user ${who.identity.userId} (${who.identity.userName}) in branch ${branchId}`);

    const call = async (method: 'GET' | 'POST', route: string, body?: unknown) => {
      const res = await fetch(ORIGIN + route, {
        method, redirect: 'manual', cache: 'no-store',
        headers: { cookie, accept: 'application/json', origin: ORIGIN, 'x-agent-service-caller': 'referral-credit-program',
          ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      return { status: res.status, data };
    };
    const base = '/api/admin/cut-club/referrals/programs';
    const list = await call('GET', base);
    if (list.status !== 200) fail(`list drafts returned ${list.status} ${JSON.stringify(list.data)}`);
    const drafts = (list.data?.rows ?? []) as Array<{ programId: string; name: string; version: number }>;
    if (list.data?.hasMore) fail('more than 100 drafts; check by hand');
    let programId = drafts.find((d) => d.name === PROGRAM_NAME)?.programId;
    if (!programId) {
      const saved = await call('POST', base, { programId: null, expectedVersion: 0, name: PROGRAM_NAME, rules: PROGRAM_RULES });
      if (saved.status !== 201) fail(`save draft returned ${saved.status} ${JSON.stringify(saved.data)}`);
      programId = String((saved.data?.draft as { programId: string }).programId);
      console.log(`DRAFT_SAVED ${programId}`);
    } else console.log(`DRAFT_EXISTS ${programId}`);
    const state = await call('GET', `${base}/lifecycle?programId=${programId}`);
    if (state.status !== 200) fail(`read lifecycle returned ${state.status} ${JSON.stringify(state.data)}`);
    if (!state.data?.event) {
      const approved = await call('POST', `${base}/lifecycle`, { programId, expectedRevision: 0, programVersion: 1, action: 'APPROVE' });
      if (approved.status !== 201) fail(`approve returned ${approved.status} ${JSON.stringify(approved.data)}`);
      console.log(`APPROVED phase=${approved.data?.phase}`);
    } else console.log(`ALREADY_DECIDED state=${(state.data.event as { state: string }).state} phase=${state.data.phase}`);
    const final = await call('GET', `${base}/lifecycle?programId=${programId}`);
    console.log(`PROGRAM ${programId} phase=${final.data?.phase}`);
    if (final.data?.phase !== 'IN_WINDOW') fail('program is not in window after approval');
  } finally {
    await closePool();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
