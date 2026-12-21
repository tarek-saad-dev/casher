import sql from 'mssql';
import { describe, expect, it } from 'vitest';
import { deductionOffsetReviewSql } from '@/lib/treasury/deductionOffsetReviewSql';
import { setCashMoveReversalColumnsCacheForTests } from '@/lib/treasury/liveCashMoveSql';

describe.runIf(process.env.DEDUCTION_OFFSET_REVIEW_STAGING === '1')('deduction diagnostic (SQL Server, read-only)', () => {
  it('returns unique, reused and unpaired counts from exact SELECT without accessing real rows', async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw new Error('Missing staging credential');
    const pool = await new sql.ConnectionPool({ server: '127.0.0.1', port: 14330, database: 'last132_agent',
      user: 'drvo_agent', password, options: { encrypt: false, trustServerCertificate: true },
    }).connect();
    try {
      const id = (await pool.request().query('SELECT DB_NAME() db, SUSER_SNAME() login')).recordset[0];
      if (id?.db !== 'last132_agent' || String(id?.login).toLowerCase() !== 'drvo_agent') throw new Error('Not staging');
      setCashMoveReversalColumnsCacheForTests(true);
      const proof = deductionOffsetReviewSql('cm.BranchID = @branchId AND cm.invDate = @date AND (sm.ID IS NULL OR sm.BranchID = @branchId)')
        .replaceAll('dbo.TblCashMove', 'FixtureCash')
        .replaceAll('dbo.TblShiftMove', 'FixtureShift')
        .replaceAll('dbo.TblExpINCat', 'FixtureCategory')
        .replaceAll('dbo.TblExpCatEmpMap', 'FixtureMapping')
        .replaceAll('dbo.TblEmpLedgerEntry', 'FixtureLedger')
        .replaceAll('dbo.TblEmp', 'FixtureEmployee');
      const tx = new sql.Transaction(pool);
      await tx.begin();
      try {
        const result = await new sql.Request(tx).input('branchId', sql.Int, 1)
          .input('tenantId', sql.UniqueIdentifier, '00000000-0000-0000-0000-000000000001')
          .input('date', sql.Date, '2026-12-21').query(`
            ${proof.replace('WITH LegacyDeductionReceipts AS', `WITH FixtureCash AS (
              SELECT ID, BranchID, ExpINID, PaymentMethodID, invType, inOut,
                CONVERT(decimal(10,2),amount) AS GrandTolal,
                CONVERT(date,'20261221',112) AS invDate, invTime,
                1 AS BusinessDayID, 1 AS ShiftMoveID, IsReversed, CAST(NULL AS int) AS ReversalOfCashMoveId
              FROM (VALUES (1,1,2,1,N'مصروفات',N'out',50,N'08:10',0),(2,1,1,1,N'ايرادات',N'in',50,N'08:10',0),
                (3,1,2,1,N'مصروفات',N'out',100,N'08:30',0),(4,1,1,1,N'ايرادات',N'in',100,N'08:30',0),
                (5,1,1,1,N'ايرادات',N'in',100,N'08:30',0),(6,1,1,2,N'ايرادات',N'in',50,N'08:10',0),
                (7,2,1,1,N'ايرادات',N'in',50,N'08:10',0),(8,1,3,1,N'ايرادات',N'in',50,N'08:10',0),
                (9,1,1,1,N'ايرادات',N'in',50,N'08:10',1),(10,1,4,1,N'ايرادات',N'in',50,N'08:10',0)
              ) v(ID,BranchID,ExpINID,PaymentMethodID,invType,inOut,amount,invTime,IsReversed)
            ), FixtureShift AS (
              SELECT 1 AS ID, 1 AS BranchID
            ), FixtureCategory AS (
              SELECT ExpINID, CatName, ExpINType, CONVERT(uniqueidentifier,
                CASE WHEN ExpINID=4 THEN '00000000-0000-0000-0000-000000000002'
                  ELSE '00000000-0000-0000-0000-000000000001' END) AS TenantId
              FROM (VALUES (1,N'معادلة',N'ايرادات'),(2,N'سلف',N'مصروفات'),(3,N'إيراد آخر للمحل',N'ايرادات'),(4,N'معادلة',N'ايرادات')) v(ExpINID,CatName,ExpINType)
            ), FixtureMapping AS (
              SELECT 2 AS ExpINID, 1 AS EmpID, 1 AS IsActive, N'advance' AS TxnKind
            ), FixtureEmployee AS (
              SELECT 1 AS EmpID, CONVERT(uniqueidentifier,'00000000-0000-0000-0000-000000000001') AS TenantId
            ), FixtureLedger AS (
              SELECT CashMoveID, CashMoveID AS RefID, CONVERT(decimal(12,2),amount) AS Amount,
                1 AS EmpID, 1 AS BranchID, CONVERT(date,'20261221',112) AS EntryDate, 0 AS IsVoided,
                N'advance' AS EntryReason, N'debit' AS EntryDirection, N'TblCashMove' AS RefType
              FROM (VALUES (1,50),(3,100)) v(CashMoveID,amount)
            ), LegacyDeductionReceipts AS`)}
          `);
        expect(result.recordset[0]).toMatchObject({
          reviewCount: 4, reviewAmount: 300, uniqueCandidateCount: 1, ambiguousCount: 2, withoutCandidateCount: 1,
        });
      } finally { await tx.rollback(); }
    } finally { setCashMoveReversalColumnsCacheForTests(null); await pool.close(); }
  }, 30000);
});
