#!/usr/bin/env npx tsx
/**
 * Read only, on the VPS: where the largest CUT CLUB points balances come from (owner 2026-12-30: some customers
 * hold 400 to 1,000+ points). For the top balances: points by movement type in the last 90 days, paid visits and
 * invoice total behind EARN_SALE, and the balance compared with the ledger. Counts and amounts only (Actions logs
 * are public): no names, phones or client ids. No writes.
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
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  const tenant = String(process.env.CUT_CLUB_AUTH_TENANT_ID || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(tenant)) throw new Error('CUT_CLUB_AUTH_TENANT_ID missing');
  try {
    const pool = await getPool();
    const dist = (await pool.request().input('tenant', sql.UniqueIdentifier, tenant).query(`
      SELECT COUNT(*) AS N,
        SUM(CASE WHEN cl.PointsBalance>=100 THEN 1 ELSE 0 END) AS N100,
        SUM(CASE WHEN cl.PointsBalance>=250 THEN 1 ELSE 0 END) AS N250,
        SUM(CASE WHEN cl.PointsBalance>=400 THEN 1 ELSE 0 END) AS N400,
        SUM(CASE WHEN cl.PointsBalance>=1000 THEN 1 ELSE 0 END) AS N1000,
        SUM(cl.PointsBalance) AS Total
      FROM dbo.TblClientLoyalty cl JOIN dbo.TblClient c ON c.ClientID=cl.ClientID AND c.TenantId=@tenant
      WHERE cl.IsActive=1 AND cl.PointsBalance>0`)).recordset[0];
    console.log(`Wallets with points: ${dist.N}, total ${Math.round(dist.Total)}; >=100: ${dist.N100}, >=250: ${dist.N250}, >=400: ${dist.N400}, >=1000: ${dist.N1000}`);
    const rows = (await pool.request().input('tenant', sql.UniqueIdentifier, tenant).query(`
      SELECT TOP (15) cl.ClientID, cl.PointsBalance AS B, ISNULL(cl.LifetimeEarnedPoints,0) AS L, cl.TierID,
        DATEDIFF(DAY, cl.LastVisitDate, GETDATE()) AS LastVisitDays,
        (SELECT ISNULL(SUM(l.PointsDelta),0) FROM dbo.TblLoyaltyPointLedger l WHERE l.ClientID=cl.ClientID) AS LedgerNet
      FROM dbo.TblClientLoyalty cl JOIN dbo.TblClient c ON c.ClientID=cl.ClientID AND c.TenantId=@tenant
      WHERE cl.IsActive=1 AND cl.PointsBalance>0 ORDER BY cl.PointsBalance DESC`)).recordset;
    let rank = 0;
    for (const r of rows) {
      rank++;
      const moves = (await pool.request().input('c', sql.Int, r.ClientID).query(`
        SELECT MovementType AS T, COUNT(*) AS N, SUM(PointsDelta) AS P,
          SUM(CASE WHEN SourceInvID IS NOT NULL THEN 1 ELSE 0 END) AS WithInv, MAX(PointsDelta) AS MaxP
        FROM dbo.TblLoyaltyPointLedger WHERE ClientID=@c AND CreatedAt>=DATEADD(DAY,-90,GETDATE())
        GROUP BY MovementType ORDER BY SUM(PointsDelta) DESC`)).recordset;
      const parts = moves.map((m: { T: string; N: number; P: number; MaxP: number }) => `${m.T} ${Math.round(m.P)} (${m.N} rows, max ${Math.round(m.MaxP)})`).join('; ');
      console.log(`#${rank}: balance ${Math.round(r.B)} | lifetime ${Math.round(r.L)} | ledger net all time ${Math.round(r.LedgerNet)} | tier ${r.TierID} | last visit ${r.LastVisitDays ?? '?'} days ago`);
      console.log(`    last 90 days: ${parts || 'no ledger rows'}`);
    }
  } finally {
    await closePool().catch(() => undefined);
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
