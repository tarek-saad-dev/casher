#!/usr/bin/env npx tsx
/**
 * POS bookings queue, read only, on the VPS. For each branch, lists the queue the
 * cashier would see now, and for up to 5 bookings builds the invoice a tap would
 * open (services at catalog price, held CUT CLUB vouchers applied, last payment
 * method) without creating a handoff or touching a voucher. Prints counts and
 * amounts only: no names, phones, client or booking ids. No writes.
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
  const { listBookingQueueForBranch, readQueueClientExtras } = await import('../../src/lib/booking/posBookingQueue');
  const { handoffServicesFromBooking } = await import('../../src/lib/booking/posBookingQueueShared');
  const { readHeldBookingVouchers } = await import('../../src/lib/pricing/bookingReservation');
  const { applyHeldVouchersToLines } = await import('../../src/lib/pricing/posHandoffVouchers');
  let failures = 0;
  try {
    const pool = await getPool();
    const id = await pool.request().query<{ Db: string }>('SELECT DB_NAME() AS Db');
    console.log(`Database: ${id.recordset[0]?.Db}`);
    console.log(`Switch (POS_BOOKING_QUEUE_ENABLED): ${process.env.POS_BOOKING_QUEUE_ENABLED === 'true' ? 'on' : 'off'}`);
    const branches = await pool.request().query<{ BranchID: number; TenantId: string }>(`
      SELECT DISTINCT l.LegacyBranchId AS BranchID, CAST(l.TenantId AS NVARCHAR(36)) AS TenantId
      FROM dbo.Location l
      WHERE EXISTS (SELECT 1 FROM dbo.Bookings b WHERE b.BranchID = l.LegacyBranchId
        AND b.BookingDate >= DATEADD(DAY, -30, CAST(GETDATE() AS DATE)))
      ORDER BY l.LegacyBranchId`);
    const methods = await pool.request().query<{ PaymentID: number; PaymentMethod: string }>('SELECT PaymentID, PaymentMethod FROM dbo.TblPaymentMethods');
    const methodName = new Map<number, string>(methods.recordset.map((m: { PaymentID: number; PaymentMethod: string }) => [Number(m.PaymentID), String(m.PaymentMethod)]));
    for (const br of branches.recordset) {
      const items = await listBookingQueueForBranch({ branchId: br.BranchID, tenantId: br.TenantId, viewerUserId: 0 });
      const ready = items.filter((i) => i.timing === 'ready').length;
      console.log(`Branch ${br.BranchID}: ${items.length} in queue (${ready} ready, ${items.length - ready} upcoming), ` +
        `${items.filter((i) => i.blockedReason).length} need a manual invoice, ${items.filter((i) => i.heldVoucherCount > 0).length} hold a voucher`);
      let n = 0;
      for (const item of items.filter((i) => !i.blockedReason).slice(0, 5)) {
        n++;
        const reserved = await pool.request().input('b', sql.Int, item.bookingId)
          .query<{ ProID: number | null; Qty: number | null }>('SELECT ProID, Qty, EmpID FROM dbo.BookingServices WHERE BookingID=@b');
        const services = handoffServicesFromBooking(reserved.recordset) ?? [];
        const prices = await pool.request().input('b', sql.Int, item.bookingId).query<{ ProID: number; SPrice1: number }>(`
          SELECT DISTINCT p.ProID, ISNULL(p.SPrice1,0) AS SPrice1 FROM dbo.BookingServices bs JOIN dbo.TblPro p ON p.ProID = bs.ProID WHERE bs.BookingID=@b`);
        const price = new Map<number, number>(prices.recordset.map((p: { ProID: number; SPrice1: number }) => [Number(p.ProID), Number(p.SPrice1)]));
        const lines = services.map((s, i) => {
          const sp = price.get(s.proId) ?? 0;
          return { id: String(i), ProID: s.proId, Qty: s.qty, SPrice: sp, Dis: 0, DisVal: 0, SPriceAfterDis: sp * s.qty };
        });
        const missingPrice = lines.some((l) => !price.has(l.ProID));
        const vouchers = item.clientId ? await readHeldBookingVouchers({ bookingId: item.bookingId, clientId: item.clientId, tenantId: br.TenantId }) : [];
        const applied = applyHeldVouchersToLines(lines, vouchers);
        const list = lines.reduce((a, l) => a + l.SPrice * l.Qty, 0);
        const net = applied.lines.reduce((a, l) => a + l.SPriceAfterDis, 0);
        const extras = item.clientId ? await readQueueClientExtras({ clientId: item.clientId, tenantId: br.TenantId }) : null;
        const ok = lines.length === item.serviceCount && !missingPrice && applied.skipped.length === 0 && extras?.customer != null;
        if (!ok) failures++;
        const pay = extras?.preferredPaymentMethodId ? (methodName.get(extras.preferredPaymentMethodId) ?? `method ${extras.preferredPaymentMethodId}`) : 'cash default';
        console.log(`  #${n} ${item.startTime} (${item.timing}): ${lines.length} lines, list ${list} -> invoice ${net}` +
          `${applied.applied.length ? `, ${applied.applied.length} voucher` : ''}, booked ${item.bookedTotal}, pay ${pay} ${ok ? 'PASS' : 'FAIL'}`);
      }
    }
  } finally {
    await closePool?.();
  }
  if (failures) { console.error(`FAILED: ${failures}`); process.exit(1); }
  console.log('All checks passed.');
}
main().catch((e) => { console.error(e instanceof Error ? e.message : 'error'); process.exit(1); });
