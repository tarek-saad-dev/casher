#!/usr/bin/env npx tsx
/**
 * CUT CLUB points expiry, DRY RUN, read only, on the VPS.
 *
 * Owner rule (Tarek 2026-12-25): points added more than 90 days ago expire, and the customer
 * still sees them greyed out as expired. "Points" = TblClientLoyalty.PointsBalance, the
 * coins the cashier earns per visit and the CUT CLUB wallet shows. Gems (referral
 * achievements) and lifetime totals that tiers read are NOT touched.
 *
 * Rule used (Tarek 2026-12-30: the days count from the last visit): a customer who visited in the last
 * N days keeps the whole balance. Otherwise spending takes the oldest points first, so the points that
 * stay are the points earned in the last N days (refunds of earned points subtract), capped at the balance.
 * Everything above that expires.
 *
 * Prints counts and amounts only: no names, phones or client ids (Actions logs are public).
 * No writes.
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

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  const { POINTS_EXPIRY_DAYS, splitPointsByAge, visitedInWindowSql } = await import('../../src/lib/cut-club/memberReviewPoints');
  const days = Number(process.env.EXPIRY_DAYS || POINTS_EXPIRY_DAYS);
  if (!Number.isInteger(days) || days < 30 || days > 3650) throw new Error('EXPIRY_DAYS must be a whole number of days between 30 and 3650');
  try {
    const pool = await getPool();
    const id = await pool.request().query<{ Db: string; Now: Date; Cutoff: Date }>(
      `SELECT DB_NAME() AS Db, GETDATE() AS Now, DATEADD(DAY,-${days},GETDATE()) AS Cutoff`);
    const meta = id.recordset[0];
    console.log(`Database: ${meta?.Db}`);
    console.log(`Window: a visit in the last ${days} days keeps the whole balance; otherwise points earned in the last ${days} days stay. Cutoff (server time): ${new Date(meta.Cutoff).toISOString()}`);

    const rows = (await pool.request().query(`
      SELECT cl.ClientID, cl.PointsBalance,
        ISNULL(cl.LifetimeEarnedPoints,0) AS LifetimeEarned,
        cl.LastVisitDate,
        ISNULL(w.EarnedInWindow,0) AS EarnedInWindow,
        ${visitedInWindowSql(days, 'cl')} AS Visited,
        ISNULL(a.LedgerNet,0) AS LedgerNet,
        a.FirstMove
      FROM dbo.TblClientLoyalty cl
      OUTER APPLY (
        SELECT
          ISNULL(SUM(CASE WHEN l.PointsDelta>0 AND l.MovementType NOT LIKE '%REVERS%' THEN l.PointsDelta ELSE 0 END),0)
          + ISNULL(SUM(CASE WHEN l.PointsDelta<0 AND l.MovementType LIKE '%REVERS%' THEN l.PointsDelta ELSE 0 END),0)
          AS EarnedInWindow
        FROM dbo.TblLoyaltyPointLedger l
        WHERE l.ClientID=cl.ClientID AND l.CreatedAt>=DATEADD(DAY,-${days},GETDATE())
      ) w
      OUTER APPLY (
        SELECT SUM(l.PointsDelta) AS LedgerNet, MIN(l.CreatedAt) AS FirstMove
        FROM dbo.TblLoyaltyPointLedger l WHERE l.ClientID=cl.ClientID
      ) a
      WHERE cl.IsActive=1 AND cl.PointsBalance>0`)).recordset as Array<{
        ClientID: number; PointsBalance: number; LifetimeEarned: number; LastVisitDate: Date | null;
        EarnedInWindow: number; Visited: number; LedgerNet: number; FirstMove: Date | null;
      }>;

    let balanceTotal = 0, expiringTotal = 0, affected = 0, allExpire = 0, noLedger = 0, recentVisitAffected = 0;
    const drops: Array<{ before: number; after: number; lastVisitDays: number | null }> = [];
    const buckets = new Map<string, number>([['1-49', 0], ['50-199', 0], ['200-499', 0], ['500-999', 0], ['1000+', 0]]);
    const now = Date.now();
    for (const r of rows) {
      const s = splitPointsByAge(Number(r.PointsBalance), Number(r.EarnedInWindow), Number(r.Visited) === 1);
      balanceTotal += s.balance;
      if (Math.abs(Number(r.LedgerNet) - s.balance) > 0.01 && Number(r.LedgerNet) < s.balance) noLedger += 1;
      if (s.expiring <= 0) continue;
      affected += 1;
      expiringTotal += s.expiring;
      if (s.valid === 0) allExpire += 1;
      const lastVisitDays = r.LastVisitDate ? Math.floor((now - new Date(r.LastVisitDate).getTime()) / 86400000) : null;
      if (lastVisitDays !== null && lastVisitDays <= days) recentVisitAffected += 1;
      drops.push({ before: s.balance, after: s.valid, lastVisitDays });
      const e = s.expiring;
      const key = e < 50 ? '1-49' : e < 200 ? '50-199' : e < 500 ? '200-499' : e < 1000 ? '500-999' : '1000+';
      buckets.set(key, (buckets.get(key) || 0) + 1);
    }
    drops.sort((a, b) => (b.before - b.after) - (a.before - a.after));

    console.log('');
    console.log('=== Points expiry dry run (nothing was changed) ===');
    console.log(`Customers with a points balance: ${fmt(rows.length)}`);
    console.log(`Points held by them today: ${fmt(balanceTotal)}`);
    console.log(`Customers who would lose points: ${fmt(affected)}`);
    console.log(`  of them, losing their whole balance: ${fmt(allExpire)}`);
    console.log(`  of them, visited in the last ${days} days (keep their recent points): ${fmt(recentVisitAffected)}`);
    console.log(`Points that would expire: ${fmt(expiringTotal)}`);
    console.log(`Points that would stay: ${fmt(balanceTotal - expiringTotal)}`);
    console.log(`Balances higher than their own ledger history (treated as old points): ${fmt(noLedger)}`);
    console.log('Customers by points expiring:');
    for (const [k, v] of buckets) console.log(`  ${k}: ${fmt(v)}`);
    console.log('Top 10 drops (balance before -> after, days since last visit):');
    for (const d of drops.slice(0, 10)) console.log(`  ${fmt(d.before)} -> ${fmt(d.after)} (last visit ${d.lastVisitDays ?? 'unknown'} days ago)`);
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error('Dry run failed:', e instanceof Error ? e.message : e); process.exit(1); });
