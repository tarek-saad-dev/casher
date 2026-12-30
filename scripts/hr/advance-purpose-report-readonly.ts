#!/usr/bin/env npx tsx
/**
 * Read only, on the VPS. For employees whose advance (سلفة) expense category is
 * mapped to them and who have product-target postings this month, shows what the
 * expense screen's product-purpose gate sees: posting count, product earned,
 * ledger total and the ordinary withdrawal capacity. Every read runs inside a
 * transaction that is rolled back. Employee ids and amounts only. No writes.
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
  const { readProductWithdrawalPurpose } = await import('../../src/lib/services/productTargetWithdrawalPurpose');
  const { productTargetFeatureScope } = await import('../../src/lib/sales/productTargetReleasePolicy');
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
  try {
    const pool = await getPool();
    const id = await pool.request().query<{ Db: string }>('SELECT DB_NAME() AS Db');
    console.log(`Database: ${id.recordset[0]?.Db}  month: ${month}`);
    console.log(`PRODUCT_TARGET_RELEASE_MODE=${process.env.PRODUCT_TARGET_RELEASE_MODE ?? '(unset)'} LEDGER=${process.env.PRODUCT_TARGET_LEDGER_ENABLED ?? '(unset)'} PAYOUT_ALLOCATION=${process.env.PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED ?? '(unset)'} EMP_LEDGER_DUAL_WRITE=${process.env.EMP_LEDGER_DUAL_WRITE_ENABLED ?? '(unset)'}`);
    const rows = await pool.request().input('month', sql.NVarChar(7), month).query<{
      EmpID: number; ExpINID: number; CatName: string; BranchID: number; TenantId: string; Postings: number; EarnedMinor: number;
    }>(`
      SELECT m.EmpID, m.ExpINID, cat.CatName, p.BranchID, CAST(p.TenantID AS NVARCHAR(36)) AS TenantId,
        COUNT(*) AS Postings, SUM(CASE WHEN p.Kind=N'credit' THEN p.EarnedMinor ELSE -p.EarnedMinor END) AS EarnedMinor
      FROM dbo.TblExpCatEmpMap m
      JOIN dbo.TblExpINCat cat ON cat.ExpINID=m.ExpINID
      JOIN dbo.ProductTargetLedgerPosting p ON p.SellerEmpID=m.EmpID AND p.PayrollMonth=@month
      WHERE m.IsActive=1 AND m.TxnKind=N'advance'
      GROUP BY m.EmpID, m.ExpINID, cat.CatName, p.BranchID, p.TenantID
      ORDER BY p.BranchID, m.EmpID`);
    console.log(`Employees with an advance category AND product postings this month: ${rows.recordset.length}`);
    for (const r of rows.recordset) {
      const line = [`branch ${r.BranchID}`, `emp ${r.EmpID}`, `cat ${r.ExpINID} «${r.CatName}»`, `postings ${r.Postings}`, `earned ${(Number(r.EarnedMinor) / 100).toFixed(2)}`];
      line.push(`featureScope ${productTargetFeatureScope({ tenantId: r.TenantId, branchId: r.BranchID })}`);
      const tx = new sql.Transaction(pool);
      await tx.begin();
      try {
        const res = await readProductWithdrawalPurpose(tx, { tenantId: r.TenantId, branchId: r.BranchID, actorUserId: 1 }, r.EmpID, month, true);
        if (!res.available) line.push('purpose: unavailable');
        else {
          const c = res.capacity;
          line.push(`ledgerTotal ${(c.totalMinor / 100).toFixed(2)}`, `productOutstanding ${(c.outstandingMinor / 100).toFixed(2)}`,
            `ordinaryCapacity ${(c.ordinaryCapacityMinor / 100).toFixed(2)}`, `options ${res.options.length}`,
            `150 ordinary allowed: ${!(c.outstandingMinor > 0 && 15000 > c.ordinaryCapacityMinor)}`);
        }
      } catch (e) {
        line.push(`purpose error: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        await tx.rollback().catch(() => undefined);
      }
      console.log(line.join(' | '));
    }
    const recent = await pool.request().input('month', sql.NVarChar(7), month).query<{ BranchID: number; Advances: number; LastAt: string }>(`
      SELECT c.BranchID, COUNT(*) AS Advances, CONVERT(nvarchar(30), MAX(c.invDate), 120) AS LastAt
      FROM dbo.TblCashMove c JOIN dbo.TblExpCatEmpMap m ON m.ExpINID=c.ExpINID AND m.IsActive=1 AND m.TxnKind=N'advance'
      WHERE c.invType=N'مصروفات' AND c.inOut=N'out' AND CONVERT(nvarchar(7), c.invDate, 120)=@month
        AND EXISTS(SELECT 1 FROM dbo.ProductTargetLedgerPosting p WHERE p.SellerEmpID=m.EmpID AND p.BranchID=c.BranchID AND p.PayrollMonth=@month)
      GROUP BY c.BranchID`);
    console.log('Advances recorded this month for those employees (any path):');
    for (const r of recent.recordset) console.log(`  branch ${r.BranchID}: ${r.Advances}, last ${r.LastAt}`);
  } finally {
    await closePool();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
