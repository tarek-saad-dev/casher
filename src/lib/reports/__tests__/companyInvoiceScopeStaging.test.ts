import { describe, expect, it } from 'vitest';
import sql from 'mssql';
import { companyCashMovePredicate, companyInvoicePredicate, separatedProductInvoiceSql } from '../companyInvoiceScope';
import { PRODUCT_REPORT_SQL } from '../productInvoiceReport';

describe.runIf(process.env.COMPANY_INVOICE_STAGING === '1')('company invoice partition: guarded SQL Server staging', () => {
  it('executes the predicates against the actual staging schema and reconciles the partition', async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw new Error('Missing dedicated staging credential');
    const pool = await new sql.ConnectionPool({
      server: '127.0.0.1', port: 14330, database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true }, connectionTimeout: 15000, requestTimeout: 45000,
      pool: { max: 1, min: 0 },
    }).connect();
    try {
      const identity = (await pool.request().query('SELECT DB_NAME() db, SUSER_SNAME() login')).recordset[0];
      if (identity?.db !== 'last132_agent' || String(identity?.login).toLowerCase() !== 'drvo_agent') throw new Error('Unexpected staging identity');
      const fixture = await pool.request().query(`
        WITH TblinvServHead AS (
          SELECT * FROM (VALUES
            (1,N'مبيعات',1,CONVERT(date,'20261201',112)),
            (2,N'مبيعات',1,CONVERT(date,'20261201',112)),
            (3,N'مبيعات',1,CONVERT(date,'20261201',112)),
            (4,N'مبيعات',1,CONVERT(date,'20261130',112)),
            (5,N'مبيعات',1,CONVERT(date,'20261201',112)),
            (6,N'مبيعات',1,CONVERT(date,'20261201',112))
          ) t(invID,invType,BranchID,invDate)
        ), TblinvServDetail AS (
          SELECT * FROM (VALUES
            (1,N'مبيعات',10,CAST(NULL AS nvarchar(20))),
            (2,N'مبيعات',20,NULL),(2,N'مبيعات',30,NULL),
            (3,N'مبيعات',10,NULL),(3,N'مبيعات',20,NULL),
            (4,N'مبيعات',20,NULL),(6,N'مبيعات',20,NULL),(6,N'مبيعات',99,NULL)
          ) t(invID,invType,ProID,ProType)
        ), TblPro AS (
          SELECT * FROM (VALUES (10,N'serv',1,1),(20,N'pro',2,1),(30,NULL,2,1)) t(ProID,ProType,CatID,TenantId)
        ), TblCat AS (
          SELECT * FROM (VALUES (1,N'serv',1),(2,N'pro',1)) t(CatID,CatType,TenantId)
        ), Location AS (SELECT 1 LegacyBranchId, 1 TenantId)
        SELECT h.invID FROM TblinvServHead h
        WHERE ${companyInvoicePredicate().replace(/dbo\./g, '')}
        ORDER BY h.invID;
      `);
      expect(fixture.recordset.map(row => row.invID)).toEqual([1,3,4,5,6]);
      const invoiceScope = `h.invDate >= CONVERT(date,'20261101',112) AND h.invDate < CONVERT(date,'20270101',112) AND h.invType = N'مبيعات'`;
      const cashScope = `cm.invDate >= CONVERT(date,'20261201',112) AND cm.invDate < CONVERT(date,'20270101',112)`;
      const result = await pool.request().query(`
        SELECT COUNT(*) total FROM dbo.TblinvServHead h WHERE ${invoiceScope};
        SELECT COUNT(*) total FROM dbo.TblinvServHead h WHERE ${invoiceScope} AND ${companyInvoicePredicate()};
        SELECT COUNT(*) total FROM dbo.TblinvServHead h WHERE ${invoiceScope}
          AND ${separatedProductInvoiceSql()};
        SELECT COUNT(*) total FROM dbo.TblCashMove cm WHERE ${cashScope};
        SELECT COUNT(*) total FROM dbo.TblCashMove cm WHERE ${cashScope} AND ${companyCashMovePredicate()};
      `);
      const sets = result.recordsets as unknown as Array<Array<{total:number}>>;
      expect(Number(sets[1][0].total) + Number(sets[2][0].total) === Number(sets[0][0].total)).toBe(true);
      expect(Number(sets[4][0].total) <= Number(sets[3][0].total)).toBe(true);

      const candidate = (await pool.request().query(`
        SELECT TOP 1 h.BranchID FROM dbo.TblinvServHead h
        WHERE h.BranchID IS NOT NULL AND h.invType=N'مبيعات' ORDER BY h.invDate DESC
      `)).recordset[0];
      if (!candidate) throw new Error('Staging contains no invoice branch to verify');
      const bind = () => pool.request()
        .input('branchId', sql.Int, candidate.BranchID)
        .input('startDate', sql.Date, '2026-12-01')
        .input('endDate', sql.Date, '2026-12-31');
      const output = await bind().input('offset', sql.Int, 0).input('pageSize', sql.Int, 50).query(PRODUCT_REPORT_SQL);
      const [summary, invoices] = output.recordsets as unknown as [
        { invoiceCount: number; total: number }[],
        { invoiceDate: string; amount: number }[],
      ];
      const expected = (await bind().query(`
        SELECT COUNT(*) AS invoiceCount, ISNULL(SUM(CAST(ISNULL(h.GrandTotal, 0) AS decimal(19,2))),0) AS total
        FROM dbo.TblinvServHead h
        WHERE h.BranchID=@branchId AND h.invType=N'مبيعات'
          AND h.invDate>=@startDate AND h.invDate<DATEADD(day,1,@endDate)
          AND NOT ${companyInvoicePredicate()};
      `)).recordset[0];
      expect(summary[0]).toEqual(expected);
      expect(invoices).toHaveLength(Math.min(summary[0].invoiceCount, 50));
      expect(invoices.every(row => row.invoiceDate >= '2026-12-01' && row.invoiceDate <= '2026-12-31')).toBe(true);
    } finally { await pool.close(); }
  }, 120000);
});
