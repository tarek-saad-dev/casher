#!/usr/bin/env npx tsx
/**
 * Read only, on the VPS: how coins are earned on a paid visit, so the booking page
 * can show "you'll earn about N coins" with the cashier's real rule (batch 6, 2026-12-26).
 * Prints the definition of dbo.sp_Loyalty_EarnPointsFromSale, the tier multipliers,
 * and 30-day aggregates of EARN_SALE points against invoice totals. No names, phones
 * or client ids. No writes.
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
  try {
    const pool = await getPool();
    const def = await pool.request().query<{ Def: string | null }>(
      "SELECT OBJECT_DEFINITION(OBJECT_ID(N'dbo.sp_Loyalty_EarnPointsFromSale')) AS Def");
    console.log('--- sp_Loyalty_EarnPointsFromSale ---');
    console.log(def.recordset[0]?.Def ?? '(not found or no permission)');
    console.log('--- end ---');
    const tiers = await pool.request().query(
      'SELECT TierID,TierCode,MinLifetimePoints,PointsMultiplier,IsActive FROM dbo.TblLoyaltyTier ORDER BY SortOrder,TierID');
    for (const t of tiers.recordset) console.log(`tier ${t.TierID} ${t.TierCode} min=${t.MinLifetimePoints} x${t.PointsMultiplier} active=${t.IsActive}`);
    const cols = await pool.request().query<{ C: string }>(
      "SELECT c.name AS C FROM sys.columns c WHERE c.object_id=OBJECT_ID(N'dbo.TblLoyaltyPointLedger') ORDER BY c.column_id");
    console.log('Ledger columns: ' + cols.recordset.map((r: { C: string }) => r.C).join(', '));
    const agg = await pool.request().query(`
      SELECT COUNT(*) AS Rows, SUM(l.PointsDelta) AS Points,
        MIN(l.PointsDelta) AS MinPts, MAX(l.PointsDelta) AS MaxPts
      FROM dbo.TblLoyaltyPointLedger l
      WHERE l.MovementType='EARN_SALE' AND l.CreatedAt >= DATEADD(DAY,-30,SYSUTCDATETIME())`);
    console.log('EARN_SALE last 30 days: ' + JSON.stringify(agg.recordset[0]));
  } finally {
    await closePool().catch(() => undefined);
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
