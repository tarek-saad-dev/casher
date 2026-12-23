#!/usr/bin/env npx tsx
/**
 * CUT CLUB reward stock on the VPS (owner request, 2026-12-23: every reward starts at zero
 * stock and the salon sets each one in the cashier).
 *
 *   --mode=report   read only: every store item with its stock
 *   --mode=reset    sets StockQuantity=0 and UnlimitedStock=0 on every row of TblLoyaltyStoreItem,
 *                   in one transaction, printing every row before and after so it can be restored.
 *
 * Touches only stock columns. No price, item, voucher, wallet or ledger changes.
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

type Row = { ItemID: number; NameAr: string | null; IsActive: boolean; UnlimitedStock: boolean; StockQuantity: number | null };
const print = (label: string, rows: Row[]) => {
  console.log(`${label} (${rows.length} items)`);
  for (const r of rows) {
    console.log(`  item ${r.ItemID} | ${r.IsActive ? 'active' : 'inactive'} | unlimited=${r.UnlimitedStock ? 1 : 0} | stock=${r.StockQuantity ?? 'NULL'} | ${r.NameAr ?? ''}`);
  }
};

async function main() {
  const mode = process.argv.find((a) => a.startsWith('--mode='))?.slice(7);
  if (mode !== 'report' && mode !== 'reset') { console.error('STOP: mode must be report or reset'); process.exit(1); }
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const id = await pool.request().query<{ Db: string }>('SELECT DB_NAME() AS Db');
    console.log(`Database: ${id.recordset[0]?.Db}`);
    const read = async (tx?: InstanceType<typeof sql.Transaction>) =>
      (await (tx ? new sql.Request(tx) : pool.request()).query<Row>(
        'SELECT ItemID,NameAr,IsActive,UnlimitedStock,StockQuantity FROM dbo.TblLoyaltyStoreItem ORDER BY ItemID',
      )).recordset;
    if (mode === 'report') { print('Reward stock', await read()); return; }
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const before = await read(tx);
      print('Before reset', before);
      const r = await new sql.Request(tx).query(
        'UPDATE dbo.TblLoyaltyStoreItem SET StockQuantity=0,UnlimitedStock=0,UpdatedAt=GETDATE() WHERE ISNULL(StockQuantity,-1)<>0 OR UnlimitedStock<>0',
      );
      const after = await read(tx);
      if (after.some((x) => x.UnlimitedStock || x.StockQuantity !== 0)) throw Error('RESET_INCOMPLETE');
      await tx.commit();
      console.log(`Rows changed: ${r.rowsAffected[0] ?? 0}`);
      print('After reset', after);
    } catch (e) { await tx.rollback().catch(() => {}); throw e; }
  } finally { await closePool().catch(() => {}); }
}
main().catch((e) => { console.error('STOP:', e instanceof Error ? e.message : e); process.exit(1); });
