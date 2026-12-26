#!/usr/bin/env npx tsx
/**
 * DRY RUN, read only: customers saved twice with the same mobile (01… and 20… / +20 / 0020).
 * Owner request (Tarek 2026-12-26): merge each pair into the profile with the normal number.
 *
 * Prints counts only: no names, phones or client ids (Actions logs of this repo are public).
 * No writes. Every table with a ...ClientID column is found from the live schema, so nothing
 * that points at a customer is missed.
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

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const q = (s: string) => `[${s.replace(/]/g, ']]')}]`;

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  const { buildGroups, formOf, isLocalForm, normName } = await import('./duplicate-phone-shared');
  try {
    const pool = await getPool();
    const meta = (await pool.request().query(`SELECT DB_NAME() AS Db, SYSUTCDATETIME() AS Now`)).recordset[0];
    console.log(`Database: ${meta.Db}   (read only, ${new Date(meta.Now).toISOString()})`);
    const hasRef = (await pool.request().query(`SELECT COL_LENGTH('dbo.TblClient','ReferralCode') AS L`)).recordset[0].L != null;

    const rows = (await pool.request().query(`
      SELECT ClientID, CAST(TenantId AS NVARCHAR(36)) AS Tenant, [Name], LTRIM(RTRIM(Mobile)) AS Mobile,
        ${hasRef ? 'NULLIF(LTRIM(RTRIM(ReferralCode)),\'\')' : 'CAST(NULL AS NVARCHAR(40))'} AS ReferralCode
      FROM dbo.TblClient WHERE Mobile IS NOT NULL AND LTRIM(RTRIM(Mobile))<>''`)).recordset;
    const total = (await pool.request().query(`SELECT COUNT(*) AS N FROM dbo.TblClient`)).recordset[0].N;
    console.log(`\nCustomers: ${fmt(total)} profiles, ${fmt(rows.length)} with a phone`);
    const forms = new Map<string, number>();
    for (const r of rows) forms.set(formOf(r.Mobile), (forms.get(formOf(r.Mobile)) ?? 0) + 1);
    console.log('Phone spellings on profiles:');
    for (const [k, v] of [...forms].sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${fmt(v)}`);

    const g = buildGroups(rows);
    const pairs = g.mergeGroups.filter((x) => x.members.length === 2).length;
    const bigger = g.mergeGroups.length - pairs;
    const losers = g.mergeGroups.flatMap((x) => x.members.filter((m) => m !== x.keeper).map((m) => ({ id: m.ClientID, keeper: x.keeper!.ClientID, g: x })));
    console.log(`\n=== Plan ===`);
    console.log(`Merge into the 01… profile: ${fmt(g.mergeGroups.length)} customers (${fmt(pairs)} pairs, ${fmt(bigger)} with 3+ profiles), ${fmt(losers.length)} extra profiles retired`);
    console.log(`Only one profile, saved with the country code (Mobile just rewritten to 01…, nothing merged): ${fmt(g.renameOnly.length)}`);
    console.log(`Several spellings but none saved as 01… (left for a decision): ${fmt(g.noLocalGroups.length)} customers, ${fmt(g.noLocalGroups.reduce((s, x) => s + x.members.length, 0))} profiles`);
    console.log(`Same 01… number saved on 2+ profiles (older duplicates, not from booking; left for a decision): ${fmt(g.sameLocalTwice.length)} numbers, ${fmt(g.sameLocalTwice.reduce((s, x) => s + x.members.length, 0))} profiles`);
    console.log(`Phone that isn't an Egyptian mobile (left alone): ${fmt(g.notMobile.length)}`);

    // Conflicts among the groups that would be merged
    const nameDiff = g.mergeGroups.filter((x) => new Set(x.members.map((m) => normName(m.Name))).size > 1).length;
    const codesTwo = g.mergeGroups.filter((x) => new Set(x.members.map((m) => m.ReferralCode).filter(Boolean)).size > 1).length;
    const codeOnlyLoser = g.mergeGroups.filter((x) => !x.keeper!.ReferralCode && x.members.some((m) => m !== x.keeper && m.ReferralCode)).length;
    console.log(`\n=== Differences inside the groups to merge ===`);
    console.log(`Different names on the two profiles (keep the 01… profile's name): ${fmt(nameDiff)}`);
    console.log(`Two different referral codes (keep the 01… code; the other code keeps working, pointing at the kept profile): ${fmt(codesTwo)}`);
    console.log(`Referral code only on the country-code profile (move it to the kept profile): ${fmt(codeOnlyLoser)}`);

    // Everything that points at a customer
    // Temp tables live per connection: a transaction pins one connection. It is rolled back; nothing is written.
    const { sql } = await import('../../src/lib/db');
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const r = () => new sql.Request(tx);
      await r().query(`CREATE TABLE #dupmap(LoserID INT PRIMARY KEY, KeeperID INT NOT NULL)`);
      for (let i = 0; i < losers.length; i += 800) {
        const chunk = losers.slice(i, i + 800);
        await r().query(`INSERT INTO #dupmap(LoserID,KeeperID) VALUES ${chunk.map((l) => `(${Number(l.id)},${Number(l.keeper)})`).join(',')}`);
      }
      const cols = (await r().query(`
        SELECT s.name AS Sch, t.name AS Tbl, c.name AS Col
        FROM sys.columns c JOIN sys.tables t ON t.object_id=c.object_id JOIN sys.schemas s ON s.schema_id=t.schema_id
        JOIN sys.types ty ON ty.user_type_id=c.user_type_id
        WHERE c.name LIKE '%ClientID' AND ty.name IN ('int','bigint') AND t.is_ms_shipped=0
          AND NOT (t.name='TblClient' AND c.name='ClientID')
        ORDER BY t.name, c.name`)).recordset as Array<{ Sch: string; Tbl: string; Col: string }>;
      console.log(`\n=== What the extra profiles hold (rows that move to the kept profile) ===`);
      console.log(`Columns that point at a customer: ${cols.length}`);
      let movedRows = 0;
      for (const c of cols) {
        const t = `${q(c.Sch)}.${q(c.Tbl)}`;
        const res = (await r().query(`
          SELECT COUNT(*) AS Rows, COUNT(DISTINCT x.${q(c.Col)}) AS Profiles
          FROM ${t} x JOIN #dupmap d ON d.LoserID=x.${q(c.Col)}`)).recordset[0];
        if (res.Rows > 0) { movedRows += res.Rows; console.log(`  ${c.Tbl}.${c.Col}: ${fmt(res.Rows)} rows on ${fmt(res.Profiles)} profiles`); }
      }
      console.log(`  Total rows that move: ${fmt(movedRows)}`);

      // Unique keys on a customer column: both profiles having a row is a conflict to resolve, not a move
      const uniq = (await r().query(`
        SELECT t.name AS Tbl, i.name AS Idx,
          STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal) AS Cols,
          MAX(CASE WHEN c.name LIKE '%ClientID' THEN c.name END) AS ClientCol, COUNT(*) AS N, MAX(CAST(i.has_filter AS INT)) AS Filtered
        FROM sys.indexes i JOIN sys.tables t ON t.object_id=i.object_id
        JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id AND ic.is_included_column=0
        JOIN sys.columns c ON c.object_id=i.object_id AND c.column_id=ic.column_id
        WHERE i.is_unique=1 AND t.is_ms_shipped=0 AND t.name<>'TblClient'
        GROUP BY t.name, i.name
        HAVING MAX(CASE WHEN c.name LIKE '%ClientID' THEN 1 ELSE 0 END)=1`)).recordset as Array<{ Tbl: string; Idx: string; Cols: string; ClientCol: string; N: number; Filtered: number }>;
      console.log(`\n=== Unique keys on a customer (both profiles having a row needs a rule) ===`);
      for (const u of uniq) {
        const others = u.Cols.split(',').filter((x) => x !== u.ClientCol);
        const join = others.map((o) => `AND a.${q(o)} = b.${q(o)}`).join(' ');
        const res = (await r().query(`
          SELECT COUNT(*) AS N FROM #dupmap d
          JOIN dbo.${q(u.Tbl)} a ON a.${q(u.ClientCol)}=d.LoserID
          JOIN dbo.${q(u.Tbl)} b ON b.${q(u.ClientCol)}=d.KeeperID ${join}`)).recordset[0];
        console.log(`  ${u.Tbl} (${u.Cols}${u.Filtered ? ', filtered' : ''}): both profiles have a row in ${fmt(res.N)} groups`);
      }

      // Self-referral after merge (one profile referred the other)
      const refTables = (await r().query(`
        SELECT t.name AS Tbl FROM sys.tables t
        WHERE COL_LENGTH('dbo.'+t.name,'ReferrerClientID') IS NOT NULL AND COL_LENGTH('dbo.'+t.name,'ReferredClientID') IS NOT NULL`)).recordset as Array<{ Tbl: string }>;
      for (const rt of refTables) {
        const res = (await r().query(`
          SELECT COUNT(*) AS N FROM dbo.${q(rt.Tbl)} x
          LEFT JOIN #dupmap a ON a.LoserID=x.ReferrerClientID LEFT JOIN #dupmap b ON b.LoserID=x.ReferredClientID
          WHERE COALESCE(a.KeeperID,x.ReferrerClientID)=COALESCE(b.KeeperID,x.ReferredClientID) AND x.ReferrerClientID<>x.ReferredClientID`)).recordset[0];
        if (res.N > 0) console.log(`  ${rt.Tbl}: ${fmt(res.N)} rows where one profile referred its own duplicate`);
      }

      // Wallet detail
      if ((await r().query(`SELECT OBJECT_ID('dbo.TblClientLoyalty') AS O`)).recordset[0].O) {
        const w = (await r().query(`
          SELECT COUNT(*) AS Wallets, ISNULL(SUM(l.PointsBalance),0) AS Points,
            SUM(CASE WHEN k.ClientID IS NOT NULL THEN 1 ELSE 0 END) AS BothHaveWallet
          FROM #dupmap d JOIN dbo.TblClientLoyalty l ON l.ClientID=d.LoserID
          LEFT JOIN dbo.TblClientLoyalty k ON k.ClientID=d.KeeperID`)).recordset[0];
        console.log(`\nCUT CLUB wallets on the extra profiles: ${fmt(w.Wallets)} holding ${fmt(w.Points)} coins; both profiles have a wallet: ${fmt(w.BothHaveWallet)} (balances get added together)`);
      }
      if ((await r().query(`SELECT OBJECT_ID('dbo.CutClubMemberAccount') AS O`)).recordset[0].O) {
        const a = (await r().query(`
          SELECT COUNT(*) AS N, SUM(CASE WHEN a.LinkStatus='ACTIVE' THEN 1 ELSE 0 END) AS Active
          FROM #dupmap d JOIN dbo.CutClubMemberAccount a ON a.LegacyClientID=d.LoserID`)).recordset[0];
        const kept = (await r().query(`
          SELECT COUNT(DISTINCT d.KeeperID) AS N FROM #dupmap d JOIN dbo.CutClubMemberAccount a ON a.LegacyClientID=d.KeeperID`)).recordset[0];
        console.log(`CUT CLUB sign-ins linked to an extra profile: ${fmt(a.N)} (${fmt(a.Active)} active); kept profiles that already have one: ${fmt(kept.N)}`);
        const pend = (await r().query(`SELECT LinkStatus, COUNT(*) AS N FROM dbo.CutClubMemberAccount GROUP BY LinkStatus`)).recordset;
        console.log(`CUT CLUB sign-ins by status (all): ${pend.map((p: any) => `${p.LinkStatus} ${fmt(p.N)}`).join(', ')}`);
      }
    } finally {
      await tx.rollback().catch(() => {});
    }
    void isLocalForm;
    console.log('\nNo writes were made.');
  } finally {
    await closePool().catch(() => {});
  }
}

main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
