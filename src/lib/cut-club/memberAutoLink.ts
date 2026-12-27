import type { ConnectionPool, Transaction } from 'mssql';
import { sql } from '@/lib/db';

/**
 * Owner rule (Tarek 2026-12-26): a verified CUT CLUB sign-up is accepted straight away; there is no
 * staff review step. Duplicates were merged, so one number means one cashier profile.
 *
 * A member who signed up before the salon had a profile for their number (a brand-new customer who
 * signs up and then visits) was left UNLINKED, and nothing linked them once the cashier created the
 * profile at their first visit. This links such waiting accounts to their one profile later on: when
 * the member opens the site (session read) and when staff open the members list.
 *
 * Same matching as the sign-in: same tenant, the profile's Mobile normalized to 201XXXXXXXXX equals the
 * account's verified phone. Linked only when exactly one profile matches, no other account holds it,
 * and staff did not deliberately unlink the account (LinkProofType STAFF_UNLINKED).
 */
const NORMALIZED_CLIENT_PHONE = `
    CROSS APPLY (SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM(c.Mobile)),' ',''),'-',''),'+',''),'(',''),')','') AS MobileClean) cl
    CROSS APPLY (SELECT CASE
      WHEN LEN(cl.MobileClean)=11 AND cl.MobileClean LIKE '01[0125]%' THEN '2'+cl.MobileClean
      WHEN LEN(cl.MobileClean)=14 AND cl.MobileClean LIKE '00201[0125]%' THEN SUBSTRING(cl.MobileClean,3,12)
      ELSE cl.MobileClean END AS Phone) n`;

/** Waiting accounts of the tenant (optionally one account) with how many profiles share their phone. */
export const WAITING_MEMBER_MATCHES_SQL = `
  WITH waiting AS (
    SELECT a.AccountID, a.TenantId, a.PhoneNormalized
    FROM dbo.CutClubMemberAccount a
    WHERE a.TenantId=@tenant AND (@account IS NULL OR a.AccountID=@account)
      AND a.LinkStatus IN ('REVIEW_REQUIRED','UNLINKED') AND a.AccessStatus='ENABLED'
      AND ISNULL(a.LinkProofType,'') <> 'STAFF_UNLINKED'
  ), m AS (
    SELECT w.AccountID, c.ClientID
    FROM waiting w
    JOIN dbo.TblClient c ON c.TenantId=w.TenantId
    ${NORMALIZED_CLIENT_PHONE}
    WHERE n.Phone=w.PhoneNormalized
  ), counted AS (
    SELECT w.AccountID, w.TenantId, COUNT(m.ClientID) AS Matches, MIN(m.ClientID) AS ClientID
    FROM waiting w LEFT JOIN m ON m.AccountID=w.AccountID
    GROUP BY w.AccountID, w.TenantId
  )
  SELECT c.AccountID, c.TenantId, c.Matches, c.ClientID,
    CASE WHEN EXISTS (SELECT 1 FROM dbo.CutClubMemberAccount o
      WHERE o.TenantId=c.TenantId AND o.LegacyClientID=c.ClientID AND o.AccountID<>c.AccountID) THEN 1 ELSE 0 END AS Taken
  FROM counted c`;

export type WaitingMemberMatch = { AccountID: string; TenantId: string; Matches: number; ClientID: number | null; Taken: number };

const LINK_SQL = `
  UPDATE a SET LinkStatus='ACTIVE', LegacyClientID=@client, LinkApprovedBy=NULL,
    LinkApprovedAtUtc=SYSUTCDATETIME(), LinkProofType='VERIFIED_PHONE_UNIQUE', UpdatedAtUtc=SYSUTCDATETIME()
  OUTPUT INSERTED.LegacyClientID
  FROM dbo.CutClubMemberAccount a
  WHERE a.AccountID=@acc AND a.TenantId=@tenant AND a.LinkStatus IN ('REVIEW_REQUIRED','UNLINKED')
    AND a.AccessStatus='ENABLED' AND ISNULL(a.LinkProofType,'')<>'STAFF_UNLINKED'
    AND NOT EXISTS (SELECT 1 FROM dbo.CutClubMemberAccount o WITH (UPDLOCK, HOLDLOCK)
      WHERE o.TenantId=@tenant AND o.LegacyClientID=@client)`;

export async function readWaitingMemberMatches(db: ConnectionPool | Transaction, tenantId: string, accountId: string | null = null) {
  const res = await new sql.Request(db as ConnectionPool)
    .input('tenant', sql.UniqueIdentifier, tenantId)
    .input('account', sql.UniqueIdentifier, accountId)
    .query<WaitingMemberMatch>(WAITING_MEMBER_MATCHES_SQL);
  return res.recordset;
}

/**
 * Link every waiting account (or just `accountId`) that now has exactly one free profile.
 * Returns the accounts linked, keyed by account id (lower case) to the profile id.
 * A row that changed meanwhile, or hit the one-profile-one-account index, is left as it was.
 */
export async function autoLinkWaitingMembers(db: ConnectionPool, tenantId: string, accountId: string | null = null) {
  const rows = await readWaitingMemberMatches(db, tenantId, accountId);
  const linked = new Map<string, number>();
  let skipped = 0;
  for (const r of rows) {
    if (r.Matches !== 1 || r.Taken || !r.ClientID) continue;
    try {
      const res = await new sql.Request(db)
        .input('acc', sql.UniqueIdentifier, r.AccountID)
        .input('tenant', sql.UniqueIdentifier, r.TenantId)
        .input('client', sql.Int, r.ClientID)
        .query<{ LegacyClientID: number }>(LINK_SQL);
      if (res.recordset.length === 1) linked.set(String(r.AccountID).toLowerCase(), r.ClientID);
      else skipped += 1;
    } catch {
      skipped += 1;
    }
  }
  return { rows, linked, skipped };
}
