
import { afterAll, describe, expect, it, vi } from 'vitest';
import sql from 'mssql';
import { NextRequest } from 'next/server';
import { companyInvoicePredicate } from '../companyInvoiceScope';
import { liveCashMovePredicate, primeCashMoveReversalColumnsCache } from '@/lib/treasury/liveCashMoveSql';

const scope = vi.hoisted(() => ({
  pool: null as import('mssql').ConnectionPool | null,
  branch: null as { branchId: number; tenantId: string; canViewReports: boolean } | null,
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: () => {
    if (!scope.pool) throw new Error('Staging SQL pool not initialized');
    return scope.pool;
  },
}));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: async () => ({ ok: true, roles: ['admin'], isSuperAdmin: false }),
  isAuthResult: (value: { ok?: boolean }) => value.ok === true,
}));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: async () => scope.branch,
  isActiveBranchContext: (value: unknown) => Boolean(value),
}));

const cents = (amount: number) => Math.round(Number(amount) * 100);

describe.runIf(process.env.INVOICE_RECONCILIATION_STAGING === '1')('invoice and treasury bridge (guarded staging read only)', () => {
  afterAll(async () => { await scope.pool?.close(); });
  it('compares direct database totals to the actual authorized report and its two bridges', async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw new Error('Missing dedicated staging SQL credential');
    const pool = new sql.ConnectionPool({
      server: '127.0.0.1', port: 14330, database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true }, connectionTimeout: 15000, requestTimeout: 45000,
    });
    scope.pool = pool;
    await pool.connect();
    const identity = (await pool.request().query('SELECT DB_NAME() db, SUSER_SNAME() login')).recordset[0];
    if (identity?.db !== 'last132_agent' || String(identity?.login).toLowerCase() !== 'drvo_agent') {
      throw new Error('Unexpected staging SQL identity');
    }
    await primeCashMoveReversalColumnsCache(pool);
    const live = liveCashMovePredicate('cm');
    const candidate = (await pool.request().query(`
      WITH ActiveBranches AS (
        SELECT LegacyBranchId, MAX(CONVERT(nvarchar(36), TenantId)) AS TenantId
        FROM dbo.Location WHERE LegacyBranchId IS NOT NULL AND Status = N'active'
        GROUP BY LegacyBranchId HAVING COUNT(DISTINCT TenantId) = 1
      )
      SELECT TOP (1) cm.BranchID AS branchId, b.TenantId AS tenantId, CONVERT(char(10), cm.invDate, 23) AS day
      FROM dbo.TblCashMove cm
      JOIN ActiveBranches b ON b.LegacyBranchId = cm.BranchID
      LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
      WHERE cm.inOut = N'in' AND (sm.ID IS NULL OR sm.BranchID = cm.BranchID)
        AND cm.invDate <= CONVERT(date, GETUTCDATE()) AND ${live}
      GROUP BY cm.BranchID, b.TenantId, cm.invDate
      HAVING SUM(cm.GrandTolal) > 0
      ORDER BY cm.invDate DESC;
    `)).recordset[0];
    if (!candidate) throw new Error('No nonempty staged incoming scope for the reconciliation');
    scope.branch = { branchId: Number(candidate.branchId), tenantId: String(candidate.tenantId), canViewReports: true };
    const reference = await pool.request().input('branch', sql.Int, scope.branch.branchId)
      .input('day', sql.Date, candidate.day).query(`
        SELECT ISNULL(SUM(CASE WHEN h.GrandTotal > 0 THEN h.GrandTotal ELSE 0 END), 0) AS invoiceTotal
        FROM dbo.TblinvServHead h
        WHERE h.BranchID = @branch AND CAST(h.invDate AS date) = @day
          AND h.invType = N'مبيعات' AND ${companyInvoicePredicate()};
        SELECT ISNULL(SUM(cm.GrandTolal), 0) AS cashTotal
        FROM dbo.TblCashMove cm
        LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
        WHERE cm.BranchID = @branch AND cm.invDate = @day AND cm.inOut = N'in'
          AND (sm.ID IS NULL OR sm.BranchID = @branch) AND ${live};
      `);
    const [invoice, cash] = reference.recordsets as unknown as [{ invoiceTotal: number }[], { cashTotal: number }[]];
    const params = new URLSearchParams({ dateFrom: candidate.day, dateTo: candidate.day, expectedBranchId: String(scope.branch.branchId) });
    const { GET } = await import('@/app/api/treasury/invoice-reconciliation/route');
    const response = await GET(new NextRequest('http://localhost/api/treasury/invoice-reconciliation?' + params));
    expect(response.status, 'authorized route returned real staged report').toBe(200);
    const { totals, rows } = await response.json();
    expect(cents(totals.employeeCohortInvoiceNet) === cents(invoice[0].invoiceTotal), 'employee report source').toBe(true);
    expect(cents(totals.totalTreasuryCash) === cents(cash[0].cashTotal), 'treasury source').toBe(true);
    expect(cents(totals.invoiceCohortSelectedCash) + cents(totals.otherInvoiceSelectedCash)
      + cents(totals.nonInvoiceOrUnlinkedCash) === cents(totals.totalTreasuryCash), 'complete cash bridge').toBe(true);
    expect(rows.reduce((sum: number, row: { employeeNet: number | null; selectedServiceCash: number }) =>
      sum + cents(row.employeeNet ?? 0) - cents(row.selectedServiceCash), 0)
      === cents(totals.employeeNetVsServiceCashDifference), 'per-invoice employee-service bridge').toBe(true);
    console.log('Invoice/Treasury staging sources and bridge: PASS');
  }, 120000);
});
