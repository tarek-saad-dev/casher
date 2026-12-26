#!/usr/bin/env npx tsx
/**
 * Booking pricing engine, read only, on the VPS. For up to 5 customers who own a
 * service-bound CUT CLUB voucher, prices that service through the same engine,
 * voucher SQL and POS line helper the booking flow and cashier use, and checks
 * that the website price, the held-voucher check and the cashier line all agree.
 * Prints amounts and pass/fail only: no names, phones, client or voucher ids. No writes.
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
  const { quoteCart, DEFAULT_STACKING_POLICY } = await import('../../src/lib/pricing');
  const { cutClubVoucherSource, sqlVoucherReader } = await import('../../src/lib/pricing/sources/cutClubVoucher');
  const { applyHeldVouchersToLines } = await import('../../src/lib/pricing/posHandoffVouchers');
  let failures = 0;
  try {
    const pool = await getPool();
    const id = await pool.request().query<{ Db: string }>('SELECT DB_NAME() AS Db');
    console.log(`Database: ${id.recordset[0]?.Db}`);
    console.log(`Switch (BOOKING_PRICING_ENGINE_ENABLED): ${process.env.BOOKING_PRICING_ENGINE_ENABLED === 'true' ? 'on' : 'off'}`);
    const sample = await pool.request().query<{ ClientID: number; TenantId: string; ServiceID: number; SPrice1: number; ItemType: string; Value: number | null }>(`
      SELECT TOP (5) i.ClientID, CAST(c.TenantId AS NVARCHAR(36)) AS TenantId, s.ServiceID, ISNULL(p.SPrice1,0) AS SPrice1, s.ItemType, s.Value
      FROM dbo.TblClientInventory i
      INNER JOIN dbo.TblClient c ON c.ClientID = i.ClientID
      INNER JOIN dbo.TblLoyaltyStoreItem s ON s.ItemID = i.ItemID
      INNER JOIN dbo.TblPro p ON p.ProID = s.ServiceID
      WHERE i.Status = 'ACTIVE' AND (i.ExpiresAt IS NULL OR i.ExpiresAt > GETDATE())
        AND s.ItemType IN ('FREE_SERVICE','DISCOUNT_PERCENT') AND s.ServiceID IS NOT NULL AND p.SPrice1 > 0
      ORDER BY i.InventoryID DESC`);
    console.log(`Customers checked: ${sample.recordset.length}`);
    let n = 0;
    for (const r of sample.recordset) {
      n++;
      const ctx = { tenantId: r.TenantId, branchId: null, at: new Date(), clientId: r.ClientID, lines: [{ lineId: 'a', proId: r.ServiceID, qty: 1, listPrice: Number(r.SPrice1) }] };
      const cart = await quoteCart(ctx, [cutClubVoucherSource(sqlVoucherReader)], { policy: DEFAULT_STACKING_POLICY });
      const held = cart.lines[0].applied.find((a) => a.reservable);
      const pos = held
        ? applyHeldVouchersToLines([{ id: 'a', ProID: r.ServiceID, Qty: 1, SPrice: Number(r.SPrice1), Dis: 0, DisVal: 0, SPriceAfterDis: Number(r.SPrice1) }],
            [{ inventoryId: held.reservable!.inventoryId, itemType: r.ItemType as 'FREE_SERVICE' | 'DISCOUNT_PERCENT', value: r.Value === null ? null : Number(r.Value), serviceId: r.ServiceID, nameAr: 'x' }])
        : null;
      const cashier = pos ? pos.lines[0].SPriceAfterDis : Number(r.SPrice1);
      const ok = held !== undefined && Math.abs(cashier - cart.total) < 0.005;
      if (!ok) failures++;
      console.log(`#${n} ${r.ItemType === 'FREE_SERVICE' ? 'free service' : `${Number(r.Value)}%`}: catalog ${Math.round(Number(r.SPrice1))} -> website ${cart.total}, cashier ${cashier} ${ok ? 'PASS' : 'FAIL'}`);
    }
  } finally {
    await closePool?.();
  }
  if (failures) { console.error(`FAILED: ${failures}`); process.exit(1); }
  console.log('All checks passed.');
}
main().catch((e) => { console.error(e instanceof Error ? e.message : 'error'); process.exit(1); });
