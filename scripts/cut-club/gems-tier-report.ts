#!/usr/bin/env npx tsx
/**
 * CUT CLUB gems and tiers, read only, on the VPS (owner design 2026-12-23: gems from referrals,
 * Silver at 3 gems, Gold at 10, gems only raise a tier).
 * Prints counts only: the tier table, customers per current tier, customers per gem count,
 * how many gems would raise, and how many customers would drop if tiers came from gems alone.
 * No names, phones or client ids. No writes.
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
  const { matchGemTiers, gemTierFor, GEM_TIERS, readClientGems } = await import('../../src/lib/cut-club/gems');
  try {
    const pool = await getPool();
    const id = await pool.request().query<{ Db: string }>('SELECT DB_NAME() AS Db');
    console.log(`Database: ${id.recordset[0]?.Db}`);
    console.log(`Gems switch (CUT_CLUB_GEMS_ENABLED): ${process.env.CUT_CLUB_GEMS_ENABLED === 'true' ? 'on' : 'off'}`);
    const tiers = (await pool.request().query(
      'SELECT TierID,TierCode,TierNameAr,TierNameEn,SortOrder,MinLifetimePoints,PointsMultiplier,IsActive FROM dbo.TblLoyaltyTier ORDER BY SortOrder,MinLifetimePoints,TierID',
    )).recordset as Array<{ TierID: number; TierCode: string | null; TierNameAr: string | null; TierNameEn: string | null; SortOrder: number | null; MinLifetimePoints: number | null; PointsMultiplier: number | null; IsActive: boolean }>;
    console.log(`Tier table (${tiers.length} rows)`);
    for (const t of tiers) console.log(`  tier ${t.TierID} | ${t.IsActive ? 'active' : 'inactive'} | code=${t.TierCode ?? ''} | en=${t.TierNameEn ?? ''} | sort=${t.SortOrder ?? ''} | minLifetimePoints=${t.MinLifetimePoints ?? ''} | multiplier=${t.PointsMultiplier ?? ''}`);
    const active = tiers.filter((t) => t.IsActive);
    const { ladder, matched } = matchGemTiers(active);
    console.log('Gem tiers matched to rows: ' + GEM_TIERS.map((g) => `${g.code}->${matched[g.code]?.TierID ?? 'none'}`).join(', '));
    const proc = await pool.request().query<{ MentionsTier: number }>(
      "SELECT CASE WHEN OBJECT_DEFINITION(OBJECT_ID(N'dbo.sp_Loyalty_EarnPointsFromSale')) LIKE N'%TierID%' THEN 1 ELSE 0 END AS MentionsTier",
    );
    console.log(`Coin earn procedure sets or reads TierID: ${Number(proc.recordset[0]?.MentionsTier) === 1 ? 'yes' : 'no'}`);
    const rows = (await pool.request().query(`
      SELECT cl.TierID, COALESCE(g.Gems,0) AS Gems, COUNT_BIG(*) AS Customers
      FROM dbo.TblClientLoyalty cl
      JOIN dbo.TblClient c ON c.ClientID=cl.ClientID
      LEFT JOIN (SELECT TenantId,ReferrerClientID,COUNT_BIG(*) AS Gems FROM dbo.TblReferralVisitClaim
                 WHERE Status=N'APPLIED' GROUP BY TenantId,ReferrerClientID) g
        ON g.TenantId=c.TenantId AND g.ReferrerClientID=cl.ClientID
      WHERE cl.IsActive=1
      GROUP BY cl.TierID, COALESCE(g.Gems,0);`)).recordset as Array<{ TierID: number | null; Gems: number | string; Customers: number | string }>;
    const noWallet = await pool.request().query<{ N: number }>(`
      SELECT COUNT_BIG(*) AS N FROM (SELECT DISTINCT x.TenantId,x.ReferrerClientID FROM dbo.TblReferralVisitClaim x
        WHERE x.Status=N'APPLIED' AND NOT EXISTS(SELECT 1 FROM dbo.TblClientLoyalty cl WHERE cl.ClientID=x.ReferrerClientID AND cl.IsActive=1)) q;`);
    const rank = (tierId: number | null) => (tierId == null ? -1 : ladder.findIndex((r) => r.TierID === tierId));
    const perTier = new Map<string, number>(), perGem = new Map<string, number>();
    let raised = 0, wouldDrop = 0, lowered = 0, total = 0;
    const raisedTo = new Map<string, number>(), dropFrom = new Map<string, number>();
    for (const r of rows) {
      const n = Number(r.Customers), gems = Number(r.Gems);
      total += n;
      const label = String(r.TierID ?? 'none');
      perTier.set(label, (perTier.get(label) ?? 0) + n);
      const bucket = gems === 0 ? '0' : gems < 3 ? '1-2' : gems < 10 ? '3-9' : '10+';
      perGem.set(bucket, (perGem.get(bucket) ?? 0) + n);
      const gemRow = matched[gemTierFor(gems)];
      const gr = gemRow ? ladder.indexOf(gemRow) : -1, cr = rank(r.TierID);
      if (gemTierFor(gems) !== 'GUEST' && gemRow && gr > cr) { raised += n; raisedTo.set(String(gemRow.TierID), (raisedTo.get(String(gemRow.TierID)) ?? 0) + n); }
      const shown = gemTierFor(gems) !== 'GUEST' && gemRow && gr > cr ? gr : cr;
      if (shown < cr) lowered += n;
      const pureRow = gemRow ?? ladder[0];
      const pr = pureRow ? ladder.indexOf(pureRow) : -1;
      if (cr > pr) { wouldDrop += n; dropFrom.set(label, (dropFrom.get(label) ?? 0) + n); }
    }
    console.log(`Active loyalty wallets: ${total}`);
    console.log('Customers per current tier id: ' + [...perTier].map(([k, v]) => `${k}=${v}`).join(', '));
    console.log('Customers per gem count: ' + [...perGem].map(([k, v]) => `${k}=${v}`).join(', '));
    console.log(`Referrers with gems but no active wallet (shown Guest until a wallet exists): ${Number(noWallet.recordset[0]?.N ?? 0)}`);
    console.log(`Gems raise (shown tier goes up): ${raised}` + (raised ? ' -> ' + [...raisedTo].map(([k, v]) => `tier ${k}=${v}`).join(', ') : ''));
    console.log(`Customers lowered with the shipped rule (higher of current and gem tier): ${lowered}`);
    console.log(`Customers who would drop if tiers came from gems alone: ${wouldDrop}` + (wouldDrop ? ' -> from ' + [...dropFrom].map(([k, v]) => `tier ${k}=${v}`).join(', ') : ''));
    // Exercise the exact read the cashier and website use, on the referrer with the most paid referrals.
    // With no paid referral yet, read the highest-tier wallet instead, so the real query still runs.
    const top = await pool.request().query<{ TenantId: string; ClientID: number; Source: string }>(`
      SELECT TOP(1) TenantId,ReferrerClientID AS ClientID,N'top referrer' AS Source FROM dbo.TblReferralVisitClaim WHERE Status=N'APPLIED'
      GROUP BY TenantId,ReferrerClientID ORDER BY COUNT_BIG(*) DESC,ReferrerClientID;
      `);
    const fallback = top.recordset[0] ? null : await pool.request().query<{ TenantId: string; ClientID: number; Source: string }>(`
      SELECT TOP(1) c.TenantId,c.ClientID,N'highest-tier wallet' AS Source FROM dbo.TblClientLoyalty cl
      JOIN dbo.TblClient c ON c.ClientID=cl.ClientID JOIN dbo.TblLoyaltyTier t ON t.TierID=cl.TierID
      WHERE cl.IsActive=1 AND c.TenantId IS NOT NULL ORDER BY t.SortOrder DESC,cl.ClientLoyaltyID;`);
    const t = top.recordset[0] ?? fallback?.recordset[0];
    if (!t) console.log('Live read check: no customer to read.');
    else {
      const g = await readClientGems({ tenantId: String(t.TenantId), clientId: Number(t.ClientID), db: pool });
      console.log(`Live read check (${t.Source}): ${g ? `gems=${g.gems} gemTier=${g.gemTier} currentTierFound=${g.currentTierName !== null} shownTierKept=${!g.raisedByGems && g.effectiveTierName === g.currentTierName} history=${g.history.length}` : 'customer not found'}`);
    }
  } finally { await closePool().catch(() => {}); }
}
main().catch((e) => { console.error('STOP:', e instanceof Error ? e.message : String(e)); process.exit(1); });
