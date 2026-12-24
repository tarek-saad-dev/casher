#!/usr/bin/env npx tsx
/**
 * Saves the owner-approved CUT CLUB referral tree numbers through the app's own admin API, as a real
 * admin user, over loopback on the VPS (same bridge as credit-program-admin.ts). The route runs every
 * check it runs for a browser (admin level, tenant, validation, revision).
 *
 *   --mode=save-approved --run-as=<UserID>   save APPROVED below; nothing changes if it is already saved
 *
 * APPROVED is fixed here (owner, 2026-12-24 12:46Z: "نزّلها بالأرقام دي", then 13:37Z: save them yourself).
 * Nothing else can be passed in.
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';
import {isDeepStrictEqual} from 'node:util';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
const moduleWithLoad = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const originalModuleLoad = moduleWithLoad._load;
moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalModuleLoad.call(moduleWithLoad, request, parent, isMain);
};

export const APPROVED = {
  secondVisit: { enabled: true, friendCoins: 15, referrerCoins: 15, minPaidEgp: 100, minDaysAfterFirst: 3, maxDaysAfterFirst: 90 },
  level2: { enabled: true, coins: 5 },
  milestones: { enabled: true, depth: 2, steps: [
    { size: 5, coins: 25, gems: 0, titleAr: null },
    { size: 10, coins: 0, gems: 1, titleAr: 'صانع شبكة' },
    { size: 25, coins: 0, gems: 3, titleAr: 'سفير CUT' },
    { size: 50, coins: 100, gems: 5, titleAr: 'أسطورة CUT' },
  ] },
  limits: { monthlyCoinCap: 300, sameDayJoinFlag: 3 },
};
const ORIGIN = 'http://localhost:3000';
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3).trim();
function fail(message: string): never { console.error(`STOP: ${message}`); process.exit(1); }

async function main() {
  if (arg('mode') !== 'save-approved') fail('mode must be save-approved');
  const runAs = Number(arg('run-as'));
  if (!Number.isSafeInteger(runAs) || runAs < 1) fail('run-as must be a user id');
  const { parseReferralTreeSettings } = await import('../../src/lib/referrals/tree/treeSettings');
  if (!isDeepStrictEqual(parseReferralTreeSettings(APPROVED), APPROVED)) fail('approved numbers do not parse unchanged');
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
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
    const call = async (method: 'GET' | 'PUT', body?: unknown) => {
      const res = await fetch(ORIGIN + '/api/admin/cut-club/referrals/tree/settings', {
        method, redirect: 'manual', cache: 'no-store',
        headers: { cookie, accept: 'application/json', origin: ORIGIN, 'x-agent-service-caller': 'referral-tree-settings',
          ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json().catch(() => null)) as Record<string, unknown> | null };
    };
    const now = await call('GET');
    if (now.status !== 200) fail(`read settings returned ${now.status} ${JSON.stringify(now.data)}`);
    if (now.data?.stored === true && now.data?.storedInvalid !== true && isDeepStrictEqual(now.data?.settings, APPROVED)) {
      console.log(`ALREADY_SAVED revision ${now.data?.revision}`);
      return;
    }
    const saved = await call('PUT', { expectedRevision: now.data?.revision ?? null, settings: APPROVED });
    if (saved.status !== 200) fail(`save returned ${saved.status} ${JSON.stringify(saved.data)}`);
    const after = await call('GET');
    if (after.status !== 200 || after.data?.stored !== true || !isDeepStrictEqual(after.data?.settings, APPROVED))
      fail(`read back does not match: ${JSON.stringify(after.data)}`);
    console.log(`SAVED revision ${after.data?.revision}`);
  } finally {
    await closePool();
  }
}
if (process.argv[1]?.endsWith('referral-tree-settings-admin.ts'))
  main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
