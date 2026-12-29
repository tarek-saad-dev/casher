#!/usr/bin/env npx tsx
/**
 * Read only, on the VPS: how fast real customers earn CUT CLUB coins, and what the reward
 * catalog costs today, so reward prices can be set from real numbers (task 2026-12-29:
 * owner wants rewards priced in coins to be hard to get and expensive).
 * Prints counts, sums and percentiles only: no names, phones or client ids. No writes.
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

const pct = (sorted: number[], p: number) => {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
};
const dist = (label: string, values: number[]) => {
  const s = values.map(Number).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const avg = s.length ? s.reduce((a, b) => a + b, 0) / s.length : 0;
  console.log(`${label}: n=${s.length} avg=${avg.toFixed(1)} p25=${pct(s, 25)} p50=${pct(s, 50)} p75=${pct(s, 75)} p90=${pct(s, 90)} p95=${pct(s, 95)} p99=${pct(s, 99)} max=${s[s.length - 1] ?? 0}`);
  return s;
};

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const q = async (sql: string) => (await pool.request().query(sql)).recordset as Array<Record<string, any>>;

    console.log('=== Catalog (active store items) ===');
    const hasGems = (await q("SELECT CASE WHEN COL_LENGTH(N'dbo.TblLoyaltyStoreItem',N'PriceGems') IS NULL THEN 0 ELSE 1 END AS G"))[0].G === 1;
    const items = await q(`SELECT s.ItemID, s.Code, s.ItemType, s.NameAr, s.PriceCoins, ${hasGems ? 's.PriceGems' : '0 AS PriceGems'}, s.StockQuantity, s.UnlimitedStock, s.IsActive,
        (SELECT COUNT(*) FROM dbo.CutClubRewardCommand c WHERE c.ItemId=s.ItemID) AS Bought,
        (SELECT ISNULL(SUM(c.CoinsCharged),0) FROM dbo.CutClubRewardCommand c WHERE c.ItemId=s.ItemID) AS CoinsSpent
      FROM dbo.TblLoyaltyStoreItem s WHERE s.IsActive=1 ORDER BY s.ItemID`);
    for (const r of items) console.log(`item ${r.ItemID} ${r.ItemType} "${r.NameAr}" coins=${r.PriceCoins} gems=${r.PriceGems} stock=${r.UnlimitedStock ? 'unlimited' : r.StockQuantity} bought=${r.Bought} coinsSpent=${r.CoinsSpent}`);
    const cmd = await q(`SELECT COUNT(*) AS N, COUNT(DISTINCT CustomerId) AS Buyers, MIN(CreatedAtUtc) AS FirstAt, MAX(CreatedAtUtc) AS LastAt FROM dbo.CutClubRewardCommand`);
    console.log('All reward purchases: ' + JSON.stringify(cmd[0]));

    console.log('\n=== Ledger movement types, last 90 days ===');
    for (const r of await q(`SELECT MovementType, COUNT(*) AS N, SUM(PointsDelta) AS Pts FROM dbo.TblLoyaltyPointLedger
        WHERE CreatedAt>=DATEADD(DAY,-90,GETDATE()) GROUP BY MovementType ORDER BY COUNT(*) DESC`)) console.log(`  ${r.MovementType}: rows=${r.N} points=${r.Pts}`);

    console.log('\n=== Coins per paid visit (EARN_SALE rows, last 90 days) ===');
    const perVisit = await q(`SELECT PointsDelta AS P FROM dbo.TblLoyaltyPointLedger WHERE MovementType='EARN_SALE' AND PointsDelta>0 AND CreatedAt>=DATEADD(DAY,-90,GETDATE())`);
    dist('coins per visit', perVisit.map((r) => Number(r.P)));

    for (const days of [90, 180, 365]) {
      console.log(`\n=== Per customer, last ${days} days (customers with at least one EARN_SALE) ===`);
      const rows = await q(`SELECT ClientID, COUNT(*) AS Visits, SUM(PointsDelta) AS Coins,
          DATEDIFF(DAY, MIN(CreatedAt), MAX(CreatedAt)) AS SpanDays
        FROM dbo.TblLoyaltyPointLedger WHERE MovementType='EARN_SALE' AND PointsDelta>0 AND CreatedAt>=DATEADD(DAY,-${days},GETDATE())
        GROUP BY ClientID`);
      dist('visits', rows.map((r) => Number(r.Visits)));
      dist('coins earned from visits', rows.map((r) => Number(r.Coins)));
      const repeat = rows.filter((r) => Number(r.Visits) >= 2);
      const gaps = repeat.map((r) => Math.round(Number(r.SpanDays) / (Number(r.Visits) - 1)));
      dist('days between visits (repeat customers)', gaps);
      const buckets = [1, 2, 3, 4, 6, 8, 12];
      console.log('customers by visits: ' + buckets.map((b, i) => {
        const hi = buckets[i + 1];
        const n = rows.filter((r) => Number(r.Visits) >= b && (hi === undefined || Number(r.Visits) < hi)).length;
        return `${b}${hi ? '-' + (hi - 1) : '+'}=${n}`;
      }).join(' '));
      const coinThresholds = [40, 60, 95, 130, 150, 250, 400, 600, 1000];
      console.log('customers reaching coins (visits only): ' + coinThresholds.map((t) => `${t}+=${rows.filter((r) => Number(r.Coins) >= t).length}`).join(' '));
    }

    console.log('\n=== Wallets today (TblClientLoyalty, active) ===');
    const wallets = await q(`SELECT PointsBalance AS B, ISNULL(LifetimeEarnedPoints,0) AS L FROM dbo.TblClientLoyalty WHERE IsActive=1`);
    const withBal = wallets.filter((r) => Number(r.B) > 0);
    console.log(`active wallets=${wallets.length} with balance>0=${withBal.length}`);
    dist('balance (wallets with balance)', withBal.map((r) => Number(r.B)));
    const t2 = [40, 55, 60, 95, 130, 150, 250, 400, 600, 1000, 1500];
    console.log('wallets that can afford (coins only): ' + t2.map((t) => `${t}+=${withBal.filter((r) => Number(r.B) >= t).length}`).join(' '));

    console.log('\n=== Paid invoice size (EARN_SALE source invoices, last 90 days) ===');
    const inv = await q(`SELECT TOP 1 1 AS X FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.TblLoyaltyPointLedger') AND name='SourceInvID'`);
    if (inv.length) {
      const coinsToEgp = perVisit.map((r) => Number(r.P) * 10);
      dist('approx invoice EGP (coins x10, before tier)', coinsToEgp);
    }

    console.log('\n=== Gems ===');
    try {
      const g = await q(`SELECT COUNT(*) AS Claims, COUNT(DISTINCT ReferrerClientID) AS Holders FROM dbo.TblReferralVisitClaim WHERE Status='APPLIED'`);
      console.log('applied referral claims (=gems earned): ' + JSON.stringify(g[0]));
    } catch (e) { console.log('gems query skipped: ' + (e instanceof Error ? e.message : e)); }
  } finally {
    await closePool().catch(() => undefined);
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
