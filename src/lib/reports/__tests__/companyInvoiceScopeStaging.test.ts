import { describe, expect, it } from 'vitest';
import sql from 'mssql';
import { companyCashMovePredicate, companyInvoicePredicate, productOnlyInvoiceSql } from '../companyInvoiceScope';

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
      const result = await pool.request().query(`
        SELECT COUNT(*) total,
          SUM(CASE WHEN ${companyInvoicePredicate()} THEN 1 ELSE 0 END) included,
          SUM(CASE WHEN h.invDate >= CONVERT(date,'20261201',112) AND ${productOnlyInvoiceSql()} THEN 1 ELSE 0 END) excluded
        FROM dbo.TblinvServHead h
        WHERE h.invDate >= CONVERT(date,'20261101',112) AND h.invDate < CONVERT(date,'20270101',112)
          AND h.invType = N'مبيعات';
        SELECT COUNT(*) total, SUM(CASE WHEN ${companyCashMovePredicate()} THEN 1 ELSE 0 END) included
        FROM dbo.TblCashMove cm
        WHERE cm.invDate >= CONVERT(date,'20261201',112) AND cm.invDate < CONVERT(date,'20270101',112);
      `);
      const sets = result.recordsets as unknown as Array<Array<{total:number;included:number|null;excluded?:number|null}>>;
      const row = sets[0][0];
      expect(Number(row.included ?? 0) + Number(row.excluded ?? 0) === Number(row.total)).toBe(true);
      expect(Number(sets[1][0].included ?? 0) <= Number(sets[1][0].total)).toBe(true);
    } finally { await pool.close(); }
  }, 120000);
});
