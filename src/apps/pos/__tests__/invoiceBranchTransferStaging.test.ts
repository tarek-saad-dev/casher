import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import sql from 'mssql';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', async (original) => ({ ...(await original<object>()), sql: (await import('mssql')).default }));

describe.runIf(process.env.INVOICE_TRANSFER_STAGING === '1')('invoice branch transfer: rollback-only staging SQL', () => {
  let pool: sql.ConnectionPool;
  beforeAll(async () => {
    if (!process.env.DRVO_STAGING_DB_PASSWORD) throw new Error('Missing dedicated staging password');
    pool = await new sql.ConnectionPool({
      server: '127.0.0.1', port: 14330, database: 'last132_agent', user: 'drvo_agent',
      password: process.env.DRVO_STAGING_DB_PASSWORD,
      options: { encrypt: false, trustServerCertificate: true, enableArithAbort: true },
      connectionTimeout: 15000, requestTimeout: 30000, pool: { max: 2, min: 0 },
    }).connect();
    const identity = await pool.request().query('SELECT DB_NAME() AS db,SUSER_SNAME() AS login');
    if (identity.recordset[0]?.db !== 'last132_agent' || identity.recordset[0]?.login !== 'drvo_agent')
      throw new Error('Unexpected SQL identity; refusing mutation');
  });
  afterAll(async () => { await pool?.close(); });
  it('moves a real eligible staging invoice, verifies balances and rolls back every change', async () => {
    const { transferInvoiceBranch, InvoiceTransferError } = await import('@/lib/sales/transferInvoiceBranch');
    const samples = await pool.request().query(`
      SELECT TOP (15) h.invID AS invoiceId, h.BranchID AS sourceBranchId,dst.BranchID AS targetBranchId,
        sh.ID AS targetShiftId,a.UserID AS userId,l.TenantId AS tenantId,m.MembershipId AS membershipId
      FROM dbo.TblinvServHead h
      JOIN dbo.TblNewDay src ON src.ID=h.BusinessDayID AND src.BranchID=h.BranchID AND src.Status=1
      JOIN dbo.TblShiftMove ss ON ss.ID=h.ShiftMoveID AND ss.Status=1 AND ss.BranchID=src.BranchID
      JOIN dbo.TblNewDay dst ON dst.NewDay=src.NewDay AND dst.BranchID<>src.BranchID AND dst.Status=1
      JOIN dbo.TblShiftMove sh ON sh.BusinessDayID=dst.ID AND sh.BranchID=dst.BranchID AND sh.Status=1
      JOIN dbo.TblUserBranchAccess a ON a.BranchID=src.BranchID AND a.IsActive=1 AND a.CanOperate=1
      JOIN dbo.TblUserBranchAccess b ON b.BranchID=dst.BranchID AND b.UserID=a.UserID AND b.IsActive=1 AND b.CanOperate=1
      JOIN dbo.Location l ON l.LegacyBranchId=src.BranchID AND l.Status=N'active'
      JOIN dbo.Location ld ON ld.LegacyBranchId=dst.BranchID AND ld.TenantId=l.TenantId AND ld.Status=N'active'
      JOIN dbo.TenantMembership m ON m.TenantId=l.TenantId AND m.LegacyUserId=a.UserID
      WHERE h.invType=N'مبيعات' AND h.GrandTotal>0
      ORDER BY h.invID DESC
    `);
    let verified = false;
    for (const sample of samples.recordset) {
      const tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try {
        const snap = () => new sql.Request(tx).input('invoice', sql.Int, sample.invoiceId).query(`
          SELECT BranchID,BusinessDayID,ShiftMoveID,GrandTotal,ClientID,PayCash,PayVisa,invDate FROM dbo.TblinvServHead WHERE invID=@invoice AND invType=N'مبيعات';
          SELECT ID,EmpID,ProID,SValue,Qty FROM dbo.TblinvServDetail WHERE invID=@invoice AND invType=N'مبيعات' ORDER BY ID;
          SELECT ID,PayValue,PaymentMethodID FROM dbo.TblinvServPayment WHERE invID=@invoice AND invType=N'مبيعات' ORDER BY ID;
        `);
        const cashBalances = async () => {
          const data = await new sql.Request(tx).input('invoice', sql.Int, sample.invoiceId).query(`
            SELECT c.BranchID, SUM(CASE WHEN c.inOut=N'in' THEN c.GrandTolal ELSE -c.GrandTolal END) AS net
            FROM dbo.TblCashMove c WHERE (c.invID=@invoice AND c.invType=N'مبيعات')
              OR c.ReversalOfCashMoveId IN (SELECT ID FROM dbo.TblCashMove WHERE invID=@invoice AND invType=N'مبيعات')
            GROUP BY c.BranchID
          `);
          return new Map<number,number>(data.recordset.map(r => [r.BranchID,Number(r.net)]));
        };
        const before = await snap();
        const oldCash = await cashBalances();
        let result;
        try {
          result = await transferInvoiceBranch(tx, { ...sample, actor: {
            actorType: 'staff', actorId: String(sample.userId), tenantId: sample.tenantId,
            membershipId: sample.membershipId, viewLocationId: null,
          } });
        } catch (error) {
          if (error instanceof InvoiceTransferError) continue;
          throw error;
        }
        const after = await snap();
        expect(after.recordsets[0][0]).toEqual({ ...before.recordsets[0][0], BranchID: sample.targetBranchId,
          BusinessDayID: result.BusinessDayID, ShiftMoveID: sample.targetShiftId });
        expect(after.recordsets[1]).toEqual(before.recordsets[1]);
        expect(after.recordsets[2]).toEqual(before.recordsets[2]);
        const live = await new sql.Request(tx).input('invoice', sql.Int, sample.invoiceId).input('target',sql.Int,sample.targetBranchId).query(`
          SELECT COUNT(*) AS total FROM dbo.TblCashMove WHERE invID=@invoice AND invType=N'مبيعات' AND BranchID=@target AND ISNULL(IsReversed,0)=0
        `);
        expect(live.recordset[0].total).toBeGreaterThan(0);
        const newCash = await cashBalances();
        const amount = oldCash.get(sample.sourceBranchId) ?? 0;
        expect(amount).toBeGreaterThan(0);
        expect(newCash.get(sample.sourceBranchId) ?? 0).toBeCloseTo(0,2);
        expect(newCash.get(sample.targetBranchId) ?? 0).toBeCloseTo((oldCash.get(sample.targetBranchId) ?? 0)+amount,2);
        verified = true;
      } finally {
        await tx.rollback();
      }
      if (verified) {
        const restored = await pool.request().input('invoice',sql.Int,sample.invoiceId).query('SELECT BranchID FROM dbo.TblinvServHead WHERE invID=@invoice AND invType=N\'مبيعات\'');
        expect(restored.recordset[0]?.BranchID).toBe(sample.sourceBranchId);
        break;
      }
    }
    expect(verified, 'No eligible staging invoice and matching open branch shifts; no production deployment permitted').toBe(true);
  }, 120000);
});
