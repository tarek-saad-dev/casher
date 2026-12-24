#!/usr/bin/env npx tsx
/**
 * CUT CLUB reward stock on the VPS (owner request, 2026-12-23: every reward starts at zero
 * stock and the salon sets each one in the cashier).
 *
 *   --mode=report   read only: every store item with its stock, and whether purchase is ready.
 *   --mode=retire   owner request 2026-12-23: remove every existing reward from the catalog so new
 *                   ones are created from scratch. Rows are archived (IsActive=0) with stock 0, never
 *                   deleted, because customers' bought vouchers reference them and must stay valid.
 *                   One transaction; every row printed before and after so it can be restored.
 *
 * Touches only IsActive and stock columns. No price, voucher, wallet or ledger changes.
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
  if (mode !== 'report' && mode !== 'retire') { console.error('STOP: mode must be report or retire'); process.exit(1); }
  const { getPool, closePool, sql } = await import('../../src/lib/db');
  try {
    const pool = await getPool();
    const id = await pool.request().query<{ Db: string }>('SELECT DB_NAME() AS Db');
    console.log(`Database: ${id.recordset[0]?.Db}`);
    const read = async (tx?: InstanceType<typeof sql.Transaction>) =>
      (await (tx ? new sql.Request(tx) : pool.request()).query<Row>(
        'SELECT ItemID,NameAr,IsActive,UnlimitedStock,StockQuantity FROM dbo.TblLoyaltyStoreItem ORDER BY ItemID',
      )).recordset;
    if (mode === 'report') {
      print('Reward stock', await read());
      const ready = await pool.request().query<{ Cmd: number; Col: number; Vouchers: number }>(`
        SELECT CASE WHEN OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NOT NULL THEN 1 ELSE 0 END AS Cmd,
          CASE WHEN COL_LENGTH(N'dbo.CutClubRewardCommand',N'PurchaseAccountId') IS NOT NULL THEN 1 ELSE 0 END AS Col,
          (SELECT COUNT(*) FROM dbo.TblClientInventory WHERE Status=N'ACTIVE') AS Vouchers`);
      const x = ready.recordset[0];
      console.log(`Receipt table (migration 049): ${x?.Cmd === 1 && x?.Col === 1 ? 'present' : 'MISSING'}`);
      console.log(`Active customer vouchers: ${x?.Vouchers}`);
      console.log(`Purchase switch: ${process.env.CUT_CLUB_REWARD_PURCHASE_PRODUCTION === '1' ? 'on' : 'off'}`);
      // Rewards v2 (discounts, gems price): needs DRVO migration 050 before it is switched on.
      const v2 = await pool.request().query<{ Gems: number; Charged: number; Rules: number }>(`
        SELECT CASE WHEN COL_LENGTH(N'dbo.TblLoyaltyStoreItem',N'PriceGems') IS NOT NULL THEN 1 ELSE 0 END AS Gems,
          CASE WHEN COL_LENGTH(N'dbo.CutClubRewardCommand',N'GemsCharged') IS NOT NULL THEN 1 ELSE 0 END AS Charged,
          CASE WHEN EXISTS(SELECT 1 FROM sys.check_constraints WHERE name=N'CK_CutClubRewardCommand_Charged') THEN 1 ELSE 0 END AS Rules`);
      const y = v2.recordset[0];
      console.log(`Gems columns (migration 050): ${y?.Gems === 1 && y?.Charged === 1 && y?.Rules === 1 ? 'present' : 'MISSING'}`);
      console.log(`Rewards v2 switch: ${process.env.CUT_CLUB_REWARD_PRICING_V2_ENABLED === 'true' ? 'on' : 'off'}`);
      // Mystery box: needs DRVO migration 051 (prize table and index) and rewards v2 on.
      const box = await pool.request().query<{ Tbl: number; Idx: number; Boxes: number }>(`
        SELECT CASE WHEN OBJECT_ID(N'dbo.TblMysteryBoxReward',N'U') IS NOT NULL THEN 1 ELSE 0 END AS Tbl,
          CASE WHEN EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblMysteryBoxReward') AND name=N'IX_MysteryBoxReward_Box_Active') THEN 1 ELSE 0 END AS Idx,
          (SELECT COUNT(*) FROM dbo.TblLoyaltyStoreItem WHERE ItemType=N'MYSTERY_BOX') AS Boxes`);
      const z = box.recordset[0];
      console.log(`Mystery box prize table (migration 051): ${z?.Tbl === 1 && z?.Idx === 1 ? 'present' : z?.Tbl === 1 ? 'table present, index MISSING' : 'MISSING'}`);
      console.log(`Mystery box store items: ${z?.Boxes}`);
      console.log(`Mystery box switch: ${process.env.CUT_CLUB_MYSTERY_BOX_ENABLED === 'true' ? 'on' : 'off'}`);
      return;
    }
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const before = await read(tx);
      print('Before retire', before);
      const vouchers = await new sql.Request(tx).query<{ C: number }>(`SELECT COUNT(*) AS C FROM dbo.TblClientInventory WHERE Status=N'ACTIVE'`);
      const r = await new sql.Request(tx).query(
        'UPDATE dbo.TblLoyaltyStoreItem SET IsActive=0,StockQuantity=0,UnlimitedStock=0,UpdatedAt=GETDATE() WHERE IsActive<>0 OR ISNULL(StockQuantity,-1)<>0 OR UnlimitedStock<>0',
      );
      const after = await read(tx);
      if (after.some((x: Row) => x.IsActive || x.UnlimitedStock || x.StockQuantity !== 0)) throw Error('RETIRE_INCOMPLETE');
      const vouchersAfter = await new sql.Request(tx).query<{ C: number }>(`SELECT COUNT(*) AS C FROM dbo.TblClientInventory WHERE Status=N'ACTIVE'`);
      if (vouchersAfter.recordset[0]?.C !== vouchers.recordset[0]?.C) throw Error('CUSTOMER_VOUCHERS_CHANGED');
      console.log(`Active customer vouchers unchanged: ${vouchers.recordset[0]?.C}`);
      await tx.commit();
      console.log(`Rows changed: ${r.rowsAffected[0] ?? 0}`);
      print('After retire', after);
    } catch (e) { await tx.rollback().catch(() => {}); throw e; }
  } finally { await closePool().catch(() => {}); }
}
main().catch((e) => { console.error('STOP:', e instanceof Error ? e.message : e); process.exit(1); });
