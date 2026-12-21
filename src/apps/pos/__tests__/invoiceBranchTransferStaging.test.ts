import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import sql from 'mssql';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', async original => ({
  ...(await original<object>()), sql: (await import('mssql')).default,
  getPool: async () => { throw new Error('Staging fixture must only use the guarded transaction'); },
}));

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

  it.each([false,true])('creates isolated rollback-only fixture and transfers sale (treasury=%s)', async treasury => {
    const { transferInvoiceBranch, INVOICE_TRANSFER_DESTINATIONS_SQL } = await import('@/lib/sales/transferInvoiceBranch');
    const { postSaleCashMove, defaultSaleIdempotencyKey } = await import('@/apps/treasury/public');
    const { allocateInvID } = await import('@/lib/db');
    const tx = new sql.Transaction(pool);
    await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    let invoiceId: number | undefined;
    try {
      // No production or committed staging mutations. Existing staging branch grants are reused,
      // and any temporary day/shift status adjustments below are rolled back with the fixture.
      const context = await new sql.Request(tx).query(`
        SELECT TOP(1) l.TenantId AS tenantId,m.MembershipId AS membershipId,a.UserID AS userId,
          src.BranchID AS sourceBranchId,dst.BranchID AS targetBranchId,
          (SELECT TOP(1) u.UserID FROM dbo.TblUser u WHERE u.UserID<>a.UserID AND ISNULL(u.isDeleted,0)=0 ORDER BY u.UserID) AS targetUser,
          (SELECT TOP(1) ShiftID FROM dbo.TblShift ORDER BY ShiftID) AS shiftDefinition,
          (SELECT TOP(1) PaymentID FROM dbo.TblPaymentMethods ORDER BY PaymentID) AS method,
          (SELECT TOP(1) ClientID FROM dbo.TblClient ORDER BY ClientID) AS client
        FROM dbo.TblUserBranchAccess a
        JOIN dbo.TblUserBranchAccess b ON b.UserID=a.UserID AND b.BranchID<>a.BranchID
        JOIN dbo.TblBranch src ON src.BranchID=a.BranchID AND src.IsActive=1
        JOIN dbo.TblBranch dst ON dst.BranchID=b.BranchID AND dst.IsActive=1
        JOIN dbo.Location l ON l.LegacyBranchId=src.BranchID AND l.Status=N'active'
        JOIN dbo.Location ld ON ld.LegacyBranchId=dst.BranchID AND ld.TenantId=l.TenantId AND ld.Status=N'active'
        JOIN dbo.TenantMembership m ON m.TenantId=l.TenantId AND m.LegacyUserId=a.UserID
        WHERE a.IsActive=1 AND a.CanOperate=1 AND b.IsActive=1 AND b.CanOperate=1
          AND a.ValidFrom<=SYSUTCDATETIME() AND (a.ValidTo IS NULL OR a.ValidTo>SYSUTCDATETIME())
          AND b.ValidFrom<=SYSUTCDATETIME() AND (b.ValidTo IS NULL OR b.ValidTo>SYSUTCDATETIME())
        ORDER BY a.UserID,src.BranchID,dst.BranchID
      `);
      const ctx = context.recordset[0];
      if (!ctx?.targetUser || !ctx.shiftDefinition || !ctx.method || !ctx.client)
        throw new Error('Staging lacks two active authorized branches and fixture reference data');
      const fixtureDay = '2099-12-18';
      const otherDay = '2099-12-19'; // dedicated isolated business date, never committed
      const inputs = () => new sql.Request(tx).input('source',sql.Int,ctx.sourceBranchId)
        .input('target',sql.Int,ctx.targetBranchId).input('actor',sql.Int,ctx.userId)
        .input('targetUser',sql.Int,ctx.targetUser).input('day',sql.Date,fixtureDay).input('otherDay',sql.Date,otherDay)
        .input('definition',sql.Int,ctx.shiftDefinition);
      const days = await inputs().query(`
        UPDATE dbo.TblShiftMove SET Status=0 WHERE Status=1 AND (BranchID IN (@source,@target) OR UserID IN (@actor,@targetUser));
        UPDATE dbo.TblNewDay SET Status=0 WHERE Status=1 AND BranchID IN (@source,@target);
        INSERT INTO dbo.TblNewDay(BranchID,NewDay,Status) OUTPUT INSERTED.ID,INSERTED.BranchID
          VALUES(@source,@day,1),(@target,@otherDay,1);
      `);
      const sourceDay = days.recordset.find(r => r.BranchID===ctx.sourceBranchId)?.ID;
      const targetDay = days.recordset.find(r => r.BranchID===ctx.targetBranchId)?.ID;
      const shifts = await inputs().input('sourceDay',sql.Int,sourceDay).input('targetDay',sql.Int,targetDay).query(`
        INSERT INTO dbo.TblShiftMove(BranchID,BusinessDayID,NewDay,UserID,ShiftID,StartDate,StartTime,Status)
        OUTPUT INSERTED.ID,INSERTED.BranchID
        VALUES(@source,@sourceDay,@day,@actor,@definition,@day,N'12:00 PM',1),
          (@target,@targetDay,@otherDay,@targetUser,@definition,@otherDay,N'12:00 PM',1);
      `);
      const sourceShift = shifts.recordset.find(r => r.BranchID===ctx.sourceBranchId)?.ID;
      const targetShift = shifts.recordset.find(r => r.BranchID===ctx.targetBranchId)?.ID;
      const actor = { actorType: 'staff' as const, actorId: String(ctx.userId), tenantId: ctx.tenantId,
        membershipId: ctx.membershipId, viewLocationId: null };
      invoiceId = await allocateInvID(tx,'TblinvServHead','مبيعات',5000);
      if (treasury) await postSaleCashMove(tx,actor,{
        tenantId:ctx.tenantId,saleInvId:invoiceId,invType:'مبيعات',invDate:fixtureDay,invTime:'12:00',
        clientId:ctx.client,amount:100,inOut:'in',notes:'STAGING TRANSFER FIXTURE',
        shiftMoveId:sourceShift,paymentMethodId:ctx.method,branchId:ctx.sourceBranchId,businessDayId:sourceDay,
        sourceRef:`pos-sale:${invoiceId}`,idempotencyKey:defaultSaleIdempotencyKey(invoiceId,'مبيعات'),
      });
      const req = () => inputs().input('invoice',sql.Int,invoiceId).input('sourceDay',sql.Int,sourceDay)
        .input('sourceShift',sql.Int,sourceShift).input('payment',sql.Int,ctx.method).input('client',sql.Int,ctx.client);
      await req().query(`
        INSERT INTO dbo.TblinvServHead(invID,invType,invDate,invTime,ClientID,UserID,TotalQty,SubTotal,Dis,DisVal,Tax,TaxVal,
          GrandTotal,invNotes,TotalBonus,ShiftMoveID,ReservDate,ReservTime,Notes,PayCash,PayVisa,isActive,Notes2,Payment,PayDue,PaymentMethodID,BranchID,BusinessDayID)
        VALUES(@invoice,N'مبيعات',@day,N'12:00',@client,@actor,1,100,0,0,0,0,100,N'STAGING ONLY',0,@sourceShift,
          NULL,NULL,N'STAGING ONLY',100,0,N'no',N'',100,0,@payment,@source,@sourceDay);
        INSERT INTO dbo.TblinvServPayment(invID,invType,PayDate,PayTime,PayValue,Notes,PaymentMethodID,ShiftMoveID)
        VALUES(@invoice,N'مبيعات',@day,N'12:00',100,N'STAGING ONLY',@payment,@sourceShift);
      `);
      const discover = () => new sql.Request(tx).input('invoice',sql.Int,invoiceId).input('source',sql.Int,ctx.sourceBranchId)
        .input('user',sql.Int,ctx.userId).input('tenant',sql.UniqueIdentifier,ctx.tenantId).query(INVOICE_TRANSFER_DESTINATIONS_SQL);
      // Owner-authorized transfer-only path: receiving branch operate grant absent.
      await inputs().query('UPDATE dbo.TblUserBranchAccess SET CanOperate=0 WHERE UserID=@actor AND BranchID=@target');
      const available = await discover();
      expect(available.recordsets[0][0]).toMatchObject({SourceDay:fixtureDay,SourceBlock:null});
      expect(available.recordsets[1].find(r => r.BranchID===ctx.targetBranchId)).toMatchObject({
        ShiftID:targetShift,BusinessDate:otherDay,UnavailableReason:null,
      });
      await inputs().input('targetShift',sql.Int,targetShift).query('UPDATE dbo.TblShiftMove SET Status=0 WHERE ID=@targetShift');
      expect((await discover()).recordsets[1].find(r => r.BranchID===ctx.targetBranchId)).toMatchObject({
        ShiftID:null,UnavailableReason:'لا توجد وردية مفتوحة',
      });
      await inputs().input('targetShift',sql.Int,targetShift).query('UPDATE dbo.TblShiftMove SET Status=1 WHERE ID=@targetShift');
      const result = await transferInvoiceBranch(tx,{ invoiceId, sourceBranchId:ctx.sourceBranchId,targetBranchId:ctx.targetBranchId,
        targetShiftId:targetShift,targetBusinessDate:otherDay,userId:ctx.userId,tenantId:ctx.tenantId,actor });
      expect(result).toMatchObject({ BranchID:ctx.targetBranchId,BusinessDayID:targetDay,ShiftMoveID:targetShift });
      const checks = await req().query(`
        SELECT BranchID,GrandTotal,ClientID,CONVERT(char(10),invDate,23) AS InvoiceDate FROM dbo.TblinvServHead WHERE invID=@invoice AND invType=N'مبيعات';
        SELECT PayValue,ShiftMoveID,CONVERT(char(10),PayDate,23) AS PaymentDate FROM dbo.TblinvServPayment WHERE invID=@invoice AND invType=N'مبيعات';
        SELECT c.BranchID,CONVERT(char(10),c.invDate,23) AS CashDate,SUM(CASE WHEN c.inOut=N'in' THEN c.GrandTolal ELSE -c.GrandTolal END) AS net
        FROM dbo.TblCashMove c WHERE (c.invID=@invoice AND c.invType=N'مبيعات')
          OR c.ReversalOfCashMoveId IN (SELECT ID FROM dbo.TblCashMove WHERE invID=@invoice AND invType=N'مبيعات')
        GROUP BY c.BranchID,CONVERT(char(10),c.invDate,23);
      `);
      expect(checks.recordsets[0][0]).toMatchObject({ BranchID:ctx.targetBranchId,GrandTotal:100,ClientID:ctx.client,InvoiceDate:otherDay });
      expect(checks.recordsets[1][0]).toMatchObject({ PayValue:100,ShiftMoveID:targetShift,PaymentDate:otherDay });
      const cash = new Map<number,number>(checks.recordsets[2].map(r => [r.BranchID,Number(r.net)]));
      expect(cash.get(ctx.sourceBranchId) ?? 0).toBeCloseTo(0,2);
      expect(cash.get(ctx.targetBranchId)).toBeCloseTo(100,2);
      expect(checks.recordsets[2].find(r => r.BranchID===ctx.targetBranchId)).toMatchObject({CashDate:otherDay});
    } finally {
      await tx.rollback();
    }
    if (!invoiceId) throw new Error('Fixture invoice not allocated');
    const residue = await pool.request().input('invoice',sql.Int,invoiceId).query(`
      SELECT (SELECT COUNT(*) FROM dbo.TblinvServHead WHERE invID=@invoice AND invType=N'مبيعات')
        +(SELECT COUNT(*) FROM dbo.TblinvServPayment WHERE invID=@invoice AND invType=N'مبيعات')
        +(SELECT COUNT(*) FROM dbo.TblCashMove WHERE invID=@invoice AND invType=N'مبيعات')
        +(SELECT COUNT(*) FROM dbo.TreasuryMovementRegistry WHERE SourceRef=N'pos-sale:'+CONVERT(nvarchar(20),@invoice)) AS count
    `);
    expect(residue.recordset[0]?.count).toBe(0);
  }, 120000);
});
