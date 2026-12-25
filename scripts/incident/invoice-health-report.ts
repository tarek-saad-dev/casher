#!/usr/bin/env npx tsx
/**
 * Incident 2026-12-25, read only, on the VPS. Counts only: no names, phones, client ids,
 * amounts or invoice numbers. No writes.
 * - sales invoices per branch per hour (UTC) today
 * - Location rows per legacy branch 1 and 3 (all tenants, any status): the product check needs exactly one
 * - product target earning rows per branch (decides whether off mode is fully off)
 * - product release mode name only
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
const m = Module as unknown as { _load: (r: string, p: unknown, i: boolean) => unknown };
const orig = m._load;
m._load = function (r: string, p: unknown, i: boolean) { if (r === 'server-only') return {}; return orig.call(m, r, p, i); };

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const cols = await pool.request().query<{ T: string; C: string; Ty: string; L: number | null; N: string }>(`
      SELECT TABLE_NAME AS T, COLUMN_NAME AS C, DATA_TYPE AS Ty, CHARACTER_MAXIMUM_LENGTH AS L, IS_NULLABLE AS N
      FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='dbo' AND TABLE_NAME IN ('TblinvServDetail','TblinvServHead','TblCashMove','TblinvServPayment')
        AND DATA_TYPE IN ('nvarchar','varchar','nchar','char') ORDER BY TABLE_NAME, ORDINAL_POSITION`);
    for (const r of cols.recordset) console.log(`col ${r.T}.${r.C} ${r.Ty}(${r.L}) null=${r.N}`);
    const trg = await pool.request().query<{ T: string; N: string; D: number }>(`
      SELECT OBJECT_NAME(parent_id) AS T, name AS N, is_disabled AS D FROM sys.triggers WHERE parent_id IN (OBJECT_ID('dbo.TblinvServDetail'),OBJECT_ID('dbo.TblinvServHead'),OBJECT_ID('dbo.TblCashMove'))`);
    for (const r of trg.recordset) console.log(`trigger ${r.T}.${r.N} disabled=${r.D}`);
    console.log('Release mode: ' + (process.env.PRODUCT_TARGET_RELEASE_MODE ?? '(not set)'));
    const hours = await pool.request().query<{ BranchID: number; Hr: number; N: number }>(`
      SELECT h.BranchID, DATEPART(hour, DATEADD(hour,-2,CAST(h.invDate AS datetime)+CAST(h.invTime AS datetime))) AS Hr, COUNT_BIG(*) AS N
      FROM dbo.TblinvServHead h WHERE h.invType=N'مبيعات' AND h.invDate>=CONVERT(date,'2026-12-24') AND h.BranchID IN (1,3)
      GROUP BY h.BranchID, CONVERT(date,h.invDate), DATEPART(hour, DATEADD(hour,-2,CAST(h.invDate AS datetime)+CAST(h.invTime AS datetime)))
      ORDER BY 1,2`).catch(async () => pool.request().query<{ BranchID: number; Hr: number; N: number }>(`
      SELECT BranchID, -1 AS Hr, COUNT_BIG(*) AS N FROM dbo.TblinvServHead WHERE invType=N'مبيعات' AND invDate=CONVERT(date,'2026-12-25') AND BranchID IN (1,3) GROUP BY BranchID`));
    console.log('Sales invoices since Dec 24 by branch and hour (UTC, approx):');
    for (const r of hours.recordset) console.log(`  branch ${r.BranchID} hour ${r.Hr}: ${r.N}`);
    const today = await pool.request().query<{ BranchID: number; D: string; N: number }>(`
      SELECT BranchID, CONVERT(varchar(10),invDate,23) AS D, COUNT_BIG(*) AS N FROM dbo.TblinvServHead
      WHERE invType=N'مبيعات' AND invDate>=CONVERT(date,'2026-12-23') AND BranchID IN (1,3) GROUP BY BranchID, CONVERT(varchar(10),invDate,23) ORDER BY 2,1`);
    for (const r of today.recordset) console.log(`  business date ${r.D} branch ${r.BranchID}: ${r.N}`);
    const loc = await pool.request().query<{ B: number; N: number }>(`
      SELECT LegacyBranchId AS B, COUNT_BIG(*) AS N FROM dbo.Location WHERE LegacyBranchId IN (1,3) GROUP BY LegacyBranchId`);
    for (const r of loc.recordset) console.log(`Location rows for legacy branch ${r.B}: ${r.N}`);
    const earn = await pool.request().query<{ B: number; N: number }>(`
      IF OBJECT_ID(N'dbo.ProductTargetEarning',N'U') IS NULL SELECT 0 AS B, 0 AS N
      ELSE EXEC(N'SELECT BranchID AS B, COUNT_BIG(*) AS N FROM dbo.ProductTargetEarning GROUP BY BranchID')`);
    console.log('Product target earning rows: ' + (earn.recordset.map(r => `branch ${r.B}=${r.N}`).join(', ') || 'none'));
  } finally { await closePool(); }
}
main().catch((e) => { console.error('Report failed: ' + (e instanceof Error ? e.message.slice(0, 200) : 'error')); process.exit(1); });
