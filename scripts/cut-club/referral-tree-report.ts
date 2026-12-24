#!/usr/bin/env npx tsx
/**
 * CUT CLUB referral tree, read only, on the VPS. Counts only: no names, phones or client ids. No writes.
 * Shows whether migration 052 and the switches are in place, the saved settings revision, how big the
 * trees are today, and how many customers would reach each milestone the moment payouts start.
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

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  const { DEFAULT_REFERRAL_TREE_SETTINGS, readStoredTreeSettings } = await import('../../src/lib/referrals/tree/treeSettings');
  try {
    const pool = await getPool();
    const id = await pool.request().query<{ Db: string }>('SELECT DB_NAME() AS Db');
    console.log(`Database: ${id.recordset[0]?.Db}`);
    console.log(`Payouts switch (CUT_CLUB_REFERRAL_TREE_ENABLED): ${process.env.CUT_CLUB_REFERRAL_TREE_ENABLED === 'true' ? 'on' : 'off'}`);
    console.log(`Admin switch (CUT_CLUB_REFERRAL_TREE_ADMIN_ENABLED): ${process.env.CUT_CLUB_REFERRAL_TREE_ADMIN_ENABLED === 'true' ? 'on' : 'off'}`);
    const schema = await pool.request().query<{ S: number; A: number }>(`SELECT
      CASE WHEN OBJECT_ID(N'dbo.CutClubReferralTreeSettings',N'U') IS NULL THEN 0 ELSE 1 END AS S,
      CASE WHEN OBJECT_ID(N'dbo.CutClubReferralTreeAward',N'U') IS NULL THEN 0 ELSE 1 END AS A`);
    const ready = Number(schema.recordset[0]?.S) === 1 && Number(schema.recordset[0]?.A) === 1;
    console.log(`Migration 052 tables present: ${ready ? 'yes' : 'no'}`);
    if (!ready && process.argv.includes('--require-schema')) { console.error('Migration 052 is not applied; nothing switched.'); process.exitCode = 3; return; }
    let settings = DEFAULT_REFERRAL_TREE_SETTINGS;
    if (ready) {
      const s = await pool.request().query<{ Revision: number; SettingsJson: string }>('SELECT Revision,SettingsJson FROM dbo.CutClubReferralTreeSettings');
      for (const row of s.recordset) {
        const parsed = readStoredTreeSettings(row.SettingsJson);
        console.log(`Saved settings: revision ${row.Revision}, ${parsed ? 'valid' : 'INVALID (no payouts until saved again)'}`);
        if (parsed) settings = parsed;
      }
      if (!s.recordset.length) console.log('Saved settings: none (no payouts until the owner saves them in admin CUT CLUB)');
      const a = await pool.request().query<{ Kind: string; Status: string; N: number; Coins: number; Gems: number }>(
        'SELECT Kind,Status,COUNT_BIG(*) AS N,ISNULL(SUM(CAST(Coins AS BIGINT)),0) AS Coins,ISNULL(SUM(Gems),0) AS Gems FROM dbo.CutClubReferralTreeAward GROUP BY Kind,Status ORDER BY Kind,Status');
      console.log(`Tree rewards so far: ${a.recordset.length ? a.recordset.map((r: { Kind: string; Status: string; N: number; Coins: number; Gems: number }) => `${r.Kind}/${r.Status}=${r.N} (${r.Coins} coins, ${r.Gems} gems)`).join(', ') : 'none'}`);
    }
    const sizes = await pool.request().query<{ Direct: number; Level2: number }>(`
      SELECT COUNT_BIG(DISTINCT c1.ReferredClientID) AS Direct,COUNT_BIG(DISTINCT c2.ReferredClientID) AS Level2
      FROM dbo.TblReferralVisitClaim c1
      LEFT JOIN dbo.TblReferralVisitClaim c2 ON c2.TenantId=c1.TenantId AND c2.ReferrerClientID=c1.ReferredClientID
        AND c2.Status=N'APPLIED' AND c2.ReferredClientID<>c1.ReferrerClientID
      WHERE c1.Status=N'APPLIED' GROUP BY c1.TenantId,c1.ReferrerClientID`);
    const depth = settings.milestones.depth;
    const treeSizes = sizes.recordset.map((r: { Direct: number; Level2: number }) => Number(r.Direct) + (depth === 2 ? Number(r.Level2) : 0));
    console.log(`Customers with a tree (at least one friend who paid): ${treeSizes.length}`);
    console.log(`Friends who paid a first visit with a code: ${sizes.recordset.reduce((n: number, r: { Direct: number; Level2: number }) => n + Number(r.Direct), 0)}`);
    console.log(`Customers with level-2 people: ${sizes.recordset.filter((r: { Direct: number; Level2: number }) => Number(r.Level2) > 0).length}`);
    console.log(`Biggest tree (people within ${depth} level(s)): ${treeSizes.length ? Math.max(...treeSizes) : 0}`);
    for (const step of settings.milestones.steps)
      console.log(`Would reach the ${step.size}-people milestone at switch-on: ${treeSizes.filter((n: number) => n >= step.size).length}`);
  } finally {
    await closePool?.();
  }
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
