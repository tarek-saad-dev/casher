#!/usr/bin/env npx tsx
/**
 * Creates and approves the owner-approved CUT CLUB referral credit program through the app's own
 * admin API, as a real admin user, over loopback on the VPS. Same bridge as agent tools: resolve a
 * real user and branch, mint an ordinary session with the app's own signer, call the route, which
 * runs every check it runs for a browser (admin level, tenant, branch, subscription).
 *
 *   --mode=list-admins                 read only: active admin users (id and user name)
 *   --mode=apply --run-as=<UserID>     create the draft and approve it, idempotent by name
 *   --mode=apply-coins --run-as=<UserID>
 *                                      owner decision 2026-12-23: the code owner gets 25 CUT Coins per referred
 *                                      friend's first paid invoice instead of 50 EGP credit. Approves the coins
 *                                      program (higher priority, so it is the one the cashier picks), then ends
 *                                      the credit program. Credit already earned stays spendable. Idempotent.
 *                                      Run it only after the live-coins switch, so coin awards are allowed.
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
export const COINS_PROGRAM_NAME = 'CUT CLUB referral coins 25';
export const COINS_PROGRAM_RULES = {
  ...PROGRAM_RULES,
  priority: 110,
  reward: { kind: 'PER_REFERRAL', unit: 'COINS', amount: 25 },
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
    if (mode !== 'apply' && mode !== 'apply-coins') fail('mode must be list-admins, apply or apply-coins');
    if (mode === 'apply-coins' && process.env.REFERRAL_DYNAMIC_PRODUCTION_COIN_AWARD !== '1')
      fail('coin awards are off in this environment; run the live-coins switch first');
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
    const lifecycle = async (programId: string) => {
      const state = await call('GET', `${base}/lifecycle?programId=${programId}`);
      if (state.status !== 200) fail(`read lifecycle returned ${state.status} ${JSON.stringify(state.data)}`);
      return state.data as { event: { state: string; revision: number; programVersion: number } | null; phase: string } | null;
    };
    const approve = async (name: string, rules: unknown) => {
      let programId = drafts.find((d) => d.name === name)?.programId;
      if (!programId) {
        const saved = await call('POST', base, { programId: null, expectedVersion: 0, name, rules });
        if (saved.status !== 201) fail(`save draft returned ${saved.status} ${JSON.stringify(saved.data)}`);
        programId = String((saved.data?.draft as { programId: string }).programId);
        console.log(`DRAFT_SAVED ${programId} ${name}`);
      } else console.log(`DRAFT_EXISTS ${programId} ${name}`);
      const state = await lifecycle(programId);
      if (!state?.event) {
        const approved = await call('POST', `${base}/lifecycle`, { programId, expectedRevision: 0, programVersion: 1, action: 'APPROVE' });
        if (approved.status !== 201) fail(`approve returned ${approved.status} ${JSON.stringify(approved.data)}`);
        console.log(`APPROVED phase=${approved.data?.phase}`);
      } else console.log(`ALREADY_DECIDED state=${state.event.state} phase=${state.phase}`);
      const final = await lifecycle(programId);
      console.log(`PROGRAM ${programId} phase=${final?.phase}`);
      if (final?.phase !== 'IN_WINDOW') fail(`${name} is not in window after approval`);
      return programId;
    };
    if (mode === 'apply') {
      await approve(PROGRAM_NAME, PROGRAM_RULES);
      return;
    }
    // apply-coins: coins program first, so a referral always finds an approved program, then end credit.
    await approve(COINS_PROGRAM_NAME, COINS_PROGRAM_RULES);
    const creditId = drafts.find((d) => d.name === PROGRAM_NAME)?.programId;
    if (!creditId) { console.log('CREDIT_PROGRAM_NOT_FOUND nothing to end'); return; }
    const credit = await lifecycle(creditId);
    if (!credit?.event) { console.log(`CREDIT_PROGRAM ${creditId} was never approved; nothing to end`); return; }
    if (credit.event.state === 'ENDED') { console.log(`CREDIT_PROGRAM ${creditId} already ended`); return; }
    const ended = await call('POST', `${base}/lifecycle`, { programId: creditId, expectedRevision: credit.event.revision, programVersion: credit.event.programVersion, action: 'END' });
    if (ended.status !== 201) fail(`end credit program returned ${ended.status} ${JSON.stringify(ended.data)}`);
    const after = await lifecycle(creditId);
    console.log(`CREDIT_PROGRAM ${creditId} phase=${after?.phase}`);
    if (after?.phase !== 'ENDED') fail('credit program did not end');
  } finally {
    await closePool();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
