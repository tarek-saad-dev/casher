import { describe, expect, it } from 'vitest';
import sql from 'mssql';
import { verifiedEmployeeTipSql } from '@/lib/accounting/verifiedEmployeeTipsSql';
import { setCashMoveReversalColumnsCacheForTests } from '@/lib/treasury/liveCashMoveSql';

describe.runIf(process.env.VERIFIED_EMPLOYEE_TIP_STAGING === '1')('employee tips SQL Server proof (read only)', () => {
  it('classifies only the one durable tip link; persistent staging tables are not used', async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw new Error('Missing dedicated staging credential');
    const pool = await new sql.ConnectionPool({ server: '127.0.0.1', port: 14330,
      database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true },
    }).connect();
    try {
      const row = (await pool.request().query('SELECT DB_NAME() db, SUSER_SNAME() login')).recordset[0];
      if (row?.db !== 'last132_agent' || String(row?.login).toLowerCase() !== 'drvo_agent') throw new Error('Not staging');
      setCashMoveReversalColumnsCacheForTests(true);
      const proof = verifiedEmployeeTipSql('cm', 'cat')
        .replaceAll('dbo.TblEmpLedgerEntry', 'FixtureEmployeeLedger')
        .replaceAll('dbo.TblEmp', 'FixtureEmployee')
        .replaceAll('dbo.Location', 'FixtureLocation');
      const tx = new sql.Transaction(pool);
      await tx.begin();
      try {
        // Query-scoped CTEs replace only table names. No DDL/DML or staging accounting rows.
        const fixture = await new sql.Request(tx).query<{ kind: number }>(`
          WITH FixtureCash AS (
            SELECT v.ID, v.EmpID, v.BranchID, v.IsReversed, CAST(NULL AS int) AS ReversalOfCashMoveId,
              N'ايرادات' AS invType, N'in' AS inOut, CONVERT(decimal(10,2),50) AS GrandTolal,
              CONVERT(date,'20261221',112) AS invDate
            FROM (VALUES (1,2,1,0),(2,2,1,0),(3,2,1,0),(4,2,1,0),(5,2,1,0),
                         (6,2,1,1),(7,3,10,0),(8,2,1,0),(9,2,1,0)) v(ID,EmpID,BranchID,IsReversed)
          ), FixtureLocation AS (
            SELECT v.LegacyBranchId, CONVERT(uniqueidentifier,v.TenantId) AS TenantId
            FROM (VALUES (1,'00000000-0000-0000-0000-000000000001'),(10,'00000000-0000-0000-0000-000000000002')) v(LegacyBranchId,TenantId)
          ), FixtureEmployee AS (
            SELECT EmpID, (SELECT TenantId FROM FixtureLocation l WHERE l.LegacyBranchId = v.BranchID) AS TenantId
            FROM (VALUES (2,1),(3,10)) v(EmpID,BranchID)
          ), FixtureEmployeeLedger AS (
            SELECT v.CashMoveID, v.RefID, v.EmpID, v.BranchID, CONVERT(decimal(12,2),v.Amount) AS Amount,
              CONVERT(date,v.WorkDate,112) AS EntryDate, v.IsVoided, N'tip' AS EntryReason, N'credit' AS EntryDirection,
              N'TblCashMove' AS RefType
            FROM (VALUES (1,1,2,1,50,'20261221',0),(2,2,2,1,50,'20261221',0),
                         (3,3,2,1,49,'20261221',0),(4,4,2,1,50,'20261221',0),(4,4,2,1,50,'20261221',0),
                         (5,5,2,1,50,'20261220',0),(6,6,2,1,50,'20261221',0),(7,7,3,10,50,'20261221',0),
                         (8,8,2,1,50,'20261221',1)) v(CashMoveID,RefID,EmpID,BranchID,Amount,WorkDate,IsVoided)
          )
          SELECT CASE WHEN ${proof} THEN 1 ELSE 0 END AS kind
          FROM FixtureCash cm
          CROSS APPLY (SELECT CASE WHEN cm.ID = 2 THEN N'إيراد آخر للمحل' ELSE N'تبس' END AS CatName,
            N'ايرادات' AS ExpINType, (SELECT TenantId FROM FixtureLocation WHERE LegacyBranchId = 1) AS TenantId) cat
          ORDER BY cm.ID;
        `);
        expect(fixture.recordset.map(item => item.kind)).toEqual([1,0,0,0,0,0,0,0,0]);
      } finally { await tx.rollback(); }
    } finally { setCashMoveReversalColumnsCacheForTests(null); await pool.close(); }
  }, 30000);
});
