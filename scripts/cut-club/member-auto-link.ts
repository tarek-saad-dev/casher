#!/usr/bin/env npx tsx
/**
 * Link CUT CLUB members still waiting for review to their one cashier profile (owner rule, Tarek
 * 2026-12-26: duplicates are merged, so the review step goes; a verified WhatsApp number links to its
 * profile). Same matching as the sign-in: same tenant, the profile's Mobile normalized to 201XXXXXXXXX
 * equals the account's verified phone. Only accounts with exactly one match, whose profile no other
 * account holds, and that staff did not deliberately unlink.
 *   MODE=report : counts only, no writes.
 *   MODE=apply  : links them (LinkProofType VERIFIED_PHONE_UNIQUE, no staff approver), then counts again.
 * Prints counts only (public logs).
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

const MATCHES = `
  WITH waiting AS (
    SELECT a.AccountID, a.TenantId, a.PhoneNormalized
    FROM dbo.CutClubMemberAccount a
    WHERE a.LinkStatus IN ('REVIEW_REQUIRED','UNLINKED') AND a.AccessStatus='ENABLED'
      AND ISNULL(a.LinkProofType,'') <> 'STAFF_UNLINKED'
  ), m AS (
    SELECT w.AccountID, w.TenantId, c.ClientID
    FROM waiting w
    JOIN dbo.TblClient c ON c.TenantId=w.TenantId
    CROSS APPLY (SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM(c.Mobile)),' ',''),'-',''),'+',''),'(',''),')','') AS MobileClean) cl
    CROSS APPLY (SELECT CASE
      WHEN LEN(cl.MobileClean)=11 AND cl.MobileClean LIKE '01[0125]%' THEN '2'+cl.MobileClean
      WHEN LEN(cl.MobileClean)=14 AND cl.MobileClean LIKE '00201[0125]%' THEN SUBSTRING(cl.MobileClean,3,12)
      ELSE cl.MobileClean END AS Phone) n
    WHERE n.Phone=w.PhoneNormalized
  ), counted AS (
    SELECT w.AccountID, w.TenantId, COUNT(m.ClientID) AS Matches, MIN(m.ClientID) AS ClientID
    FROM waiting w LEFT JOIN m ON m.AccountID=w.AccountID
    GROUP BY w.AccountID, w.TenantId
  )
  SELECT c.*, CASE WHEN EXISTS (SELECT 1 FROM dbo.CutClubMemberAccount o
      WHERE o.TenantId=c.TenantId AND o.LegacyClientID=c.ClientID AND o.AccountID<>c.AccountID) THEN 1 ELSE 0 END AS Taken
  FROM counted c`;

async function main() {
  const mode = process.env.MODE === 'apply' ? 'apply' : 'report';
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const summary = async (label: string) => {
      const rows = (await pool.request().query(MATCHES)).recordset as Array<{ Matches: number; Taken: number }>;
      const one = rows.filter((r) => r.Matches === 1 && !r.Taken).length;
      console.log(`${label}: waiting ${rows.length}; one profile (will link) ${one}; no profile (new member, nothing to link) ${rows.filter((r) => r.Matches === 0).length}; several profiles ${rows.filter((r) => r.Matches > 1).length}; profile held by another account ${rows.filter((r) => r.Matches === 1 && r.Taken).length}`);
      const st = (await pool.request().query(`SELECT LinkStatus, COUNT(*) AS N FROM dbo.CutClubMemberAccount GROUP BY LinkStatus`)).recordset;
      console.log(`  accounts by status: ${st.map((s: any) => `${s.LinkStatus} ${s.N}`).join(', ')}`);
    };
    await summary('Before');
    if (mode === 'apply') {
      const rows = (await pool.request().query(MATCHES)).recordset as Array<{ AccountID: string; TenantId: string; Matches: number; ClientID: number; Taken: number }>;
      let linked = 0, skipped = 0;
      for (const r of rows.filter((x) => x.Matches === 1 && !x.Taken)) {
        const res = await pool.request().input('acc', sql.UniqueIdentifier, r.AccountID).input('tenant', sql.UniqueIdentifier, r.TenantId).input('client', sql.Int, r.ClientID).query(`
          UPDATE a SET LinkStatus='ACTIVE', LegacyClientID=@client, LinkApprovedBy=NULL,
            LinkApprovedAtUtc=SYSUTCDATETIME(), LinkProofType='VERIFIED_PHONE_UNIQUE', UpdatedAtUtc=SYSUTCDATETIME()
          FROM dbo.CutClubMemberAccount a
          WHERE a.AccountID=@acc AND a.TenantId=@tenant AND a.LinkStatus IN ('REVIEW_REQUIRED','UNLINKED')
            AND a.AccessStatus='ENABLED' AND ISNULL(a.LinkProofType,'')<>'STAFF_UNLINKED'
            AND NOT EXISTS (SELECT 1 FROM dbo.CutClubMemberAccount o WITH (UPDLOCK, HOLDLOCK)
              WHERE o.TenantId=@tenant AND o.LegacyClientID=@client)`);
        if (res.rowsAffected[0] === 1) linked += 1; else skipped += 1;
      }
      console.log(`Linked: ${linked}; changed meanwhile and left: ${skipped}`);
      await summary('After');
    } else {
      console.log('No writes were made.');
    }
  } finally {
    await closePool().catch(() => {});
  }
}
main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
