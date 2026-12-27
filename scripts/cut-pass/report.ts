#!/usr/bin/env npx tsx
/**
 * Read only, on the VPS (cut-pass-switch.yml action=report): is CUT PASS ready, which cards exist,
 * how many were sold and what the salon still owes in visits. No customer names, phones or ids.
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
    console.log(`CUT_PASS_ENABLED=${process.env.CUT_PASS_ENABLED ?? '(not set, off)'}`);
    const ready = await pool.request().query(`SELECT CASE WHEN OBJECT_ID(N'dbo.TblClientPassUnit',N'U') IS NOT NULL THEN 1 ELSE 0 END AS Ready`);
    if (Number(ready.recordset[0]?.Ready) !== 1) { console.log('CUT PASS tables: missing (migration 059 not applied)'); return; }
    console.log('CUT PASS tables: present');
    const prods = await pool.request().query(`
      SELECT pp.PassProductID, pp.NameAr, pp.Status, pp.ValidityDays, pp.BranchID, ISNULL(p.SPrice1, 0) AS Price,
        (SELECT COUNT(*) FROM dbo.TblClientPass c WHERE c.PassProductID = pp.PassProductID AND c.Status <> N'CANCELLED') AS Sold
      FROM dbo.TblPassProduct pp LEFT JOIN dbo.TblPro p ON p.ProID = pp.SaleProID AND p.TenantId = pp.TenantId
      ORDER BY pp.PassProductID`);
    console.log(`Cards defined: ${prods.recordset.length}`);
    for (const r of prods.recordset) console.log(`  #${r.PassProductID} ${r.NameAr} | ${r.Status} | ${r.Price} EGP | ${r.ValidityDays} days | branch ${r.BranchID ?? 'all'} | sold ${r.Sold}`);
    const sums = await pool.request().query(`
      SELECT p.Status, COUNT(DISTINCT p.ClientPassID) AS Cards,
        SUM(CASE WHEN u.Status = N'ACTIVE' THEN u.UnitValue ELSE 0 END) AS OpenValue,
        SUM(CASE WHEN u.Status = N'USED' THEN 1 ELSE 0 END) AS UsedVisits
      FROM dbo.TblClientPass p LEFT JOIN dbo.TblClientPassUnit u ON u.ClientPassID = p.ClientPassID
      GROUP BY p.Status`);
    for (const r of sums.recordset) console.log(`Customer cards ${r.Status}: ${r.Cards}, open value ${r.OpenValue} EGP, used visits ${r.UsedVisits}`);
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((e) => { console.error('report failed:', e instanceof Error ? e.message : e); process.exit(1); });
