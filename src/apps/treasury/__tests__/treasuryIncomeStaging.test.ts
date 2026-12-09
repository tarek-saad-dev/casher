import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import sql from 'mssql';
import { NextRequest } from 'next/server';

const context = vi.hoisted(() => ({ pool: null as import('mssql').ConnectionPool | null, branch: null as { branchId: number; tenantId: string } | null }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: async () => {
    if (!context.pool) throw new Error('Staging connection not initialized');
    return context.pool;
  },
}));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: async () => context.branch,
  isActiveBranchContext: (branch: unknown) => Boolean(branch),
}));

// Opt-in only: fixed staging identity and loopback tunnel, no application/production env loading.
describe.runIf(process.env.TREASURY_INCOME_STAGING === '1')('treasury period income staging SQL (read only)', () => {
  beforeAll(async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw new Error('Missing dedicated staging credential');
    const pool = new sql.ConnectionPool({
      server: '127.0.0.1', port: 14330, database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true, enableArithAbort: true },
      connectionTimeout: 15000, requestTimeout: 45000, pool: { max: 2, min: 0 },
    });
    await pool.connect();
    context.pool = pool;
    const result = await pool.request().query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login');
    if (result.recordset[0]?.db !== 'last132_agent' || String(result.recordset[0]?.login).toLowerCase() !== 'drvo_agent') {
      throw new Error('Unexpected staging SQL identity');
    }
  }, 30000);
  afterAll(async () => { await context.pool?.close(); context.pool = null; });

  it('executes the exact route SQL and reconciles all categories against independent cash sums', async () => {
    const pool = context.pool!;
    const samples = await pool.request().query(`
      SELECT TOP (2) cm.BranchID AS branchId, l.TenantId AS tenantId,
             CONVERT(varchar(10), MAX(cm.invDate), 23) AS day
      FROM dbo.TblCashMove cm
      INNER JOIN dbo.Location l ON l.LegacyBranchId = cm.BranchID AND l.Status = N'active'
      INNER JOIN dbo.Tenant t ON t.TenantId = l.TenantId AND t.Status = N'active'
      LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
      WHERE cm.inOut = N'in' AND (sm.ID IS NULL OR sm.BranchID = cm.BranchID)
      GROUP BY cm.BranchID, l.TenantId
      ORDER BY MAX(cm.invDate) DESC
    `);
    if (!samples.recordset.length) throw new Error('Staging has no incoming movements to verify');
    const { GET } = await import('@/app/api/treasury/period-summary/route');
    let checks = 0;
    for (const sample of samples.recordset) {
      context.branch = { branchId: Number(sample.branchId), tenantId: String(sample.tenantId) };
      const day = String(sample.day);
      const user = await pool.request().input('branchId', sql.Int, context.branch.branchId)
        .input('day', sql.Date, day).query(`
          SELECT TOP (1) sm.UserID FROM dbo.TblCashMove cm
          INNER JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID AND sm.BranchID = cm.BranchID
          WHERE cm.BranchID = @branchId AND cm.invDate = @day AND cm.inOut = N'in' AND sm.UserID > 0
          ORDER BY cm.ID DESC
        `);
      const userId = user.recordset[0]?.UserID;
      for (const uid of [null, ...(userId != null ? [Number(userId)] : [])]) {
        const request = pool.request().input('branchId', sql.Int, context.branch.branchId)
          .input('day', sql.Date, day).input('uid', sql.Int, uid);
        const expected = await request.query(`
          SELECT ISNULL(SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END), 0) AS incoming,
                 ISNULL(SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END), 0) AS outgoing,
                 COUNT(cm.ID) AS moves
          FROM dbo.TblCashMove cm LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
          WHERE cm.BranchID = @branchId AND cm.invDate = @day
            AND (sm.ID IS NULL OR sm.BranchID = @branchId) AND (@uid IS NULL OR sm.UserID = @uid)
        `);
        const params = new URLSearchParams({ dateFrom: day, dateTo: day, branchId: '2147483647' });
        if (uid != null) params.set('userId', String(uid));
        const response = await GET(new NextRequest('http://localhost/api/treasury/period-summary?' + params));
        expect(response.status).toBe(200);
        const { summary } = await response.json();
        const cents = (n: number) => Math.round(Number(n) * 100);
        // Boolean checks avoid disclosing staging amounts in CI output.
        expect(cents(summary.totalIncome) === cents(expected.recordset[0].incoming)).toBe(true);
        expect(cents(summary.totalExpense) === cents(expected.recordset[0].outgoing)).toBe(true);
        expect(summary.transactionsCount === Number(expected.recordset[0].moves)).toBe(true);
        expect(Array.isArray(summary.incomeBreakdown)).toBe(true);
        expect(summary.incomeBreakdown.reduce((sum: number, source: { amount: number }) => sum + cents(source.amount), 0) === cents(summary.totalIncome)).toBe(true);
        for (const source of summary.incomeBreakdown) {
          expect(source.items.reduce((sum: number, item: { amount: number }) => sum + cents(item.amount), 0) === cents(source.amount)).toBe(true);
        }
        checks++;
      }
    }
    expect(checks).toBeGreaterThan(0);
    console.log('Treasury staging read-only reconciliations:', checks, 'PASS');
  }, 120000);
});
