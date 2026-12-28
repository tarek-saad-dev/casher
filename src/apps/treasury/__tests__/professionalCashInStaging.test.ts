import { describe, expect, it } from 'vitest';
import sql from 'mssql';
import { verifiedEmployeeTipSql } from '@/lib/accounting/verifiedEmployeeTipsSql';
import { dailyTreasuryIncomeGroupsSql } from '@/lib/treasury/dailyIncomeSql';
import { setCashMoveReversalColumnsCacheForTests } from '@/lib/treasury/liveCashMoveSql';
import { sameProfessionalCashInSnapshot } from '@/lib/treasury/professionalCashInSnapshot';
import type { TreasuryIncomeGroup } from '@/lib/treasury/incomeBreakdown';
import { professionalCashInProofSql } from '@/lib/treasury/professionalCashInProofSql';

const fixtureTables: Record<string, string> = {
  TblPaymentMethods: 'FixturePayment', TblCashMove: 'FixtureCash', TblShiftMove: 'FixtureShift', TblExpINCat: 'FixtureCategory',
  TblSettingValues: 'FixtureSetting', TblExpCatEmpMap: 'FixtureMap', TblEmp: 'FixtureEmployee', Location: 'FixtureLocation',
  TreasuryMovementRegistry: 'FixtureRegistry', TblEmpLedgerEntry: 'FixtureLedger', TblEmpBranchSettlement: 'FixtureSettlement',
};
const baseFixtures = `
  RunCases AS (SELECT id FROM (VALUES (1),(2),(3),(4),(5),(6),(7),(8),(9),(10),(11),(12),(13),(14),(15),(16),(17)) sample(id)),
  FixtureLocation AS (SELECT v.LegacyBranchId, @tenantId AS TenantId FROM (VALUES (4),(5)) v(LegacyBranchId)),
  FixtureEmployee AS (SELECT 1 AS EmpID, @tenantId AS TenantId),
  FixturePayment AS (SELECT 2 AS PaymentID, @tenantId AS TenantId),
  FixtureCash AS (
    SELECT id + 100 AS ID, CASE WHEN id = 17 THEN 99 ELSE 4 END AS BranchID, id AS ExpINID, id AS invID,
      N'ايرادات' AS invType, N'in' AS inOut, DATEFROMPARTS(2026,12,21) AS invDate, 0 AS IsReversed,
      CAST(NULL AS int) AS ReversalOfCashMoveId, CONVERT(decimal(12,2),50) AS GrandTolal,
      CAST(NULL AS int) AS ShiftMoveID, 1 AS BusinessDayID, 2 AS PaymentMethodID,
      CASE WHEN id < 12 OR id IN (13,14) THEN 1 END AS EmpID, 0 AS IsEmployeePayrollIncome, CAST(NULL AS nvarchar(80)) AS Notes
    FROM RunCases
    UNION ALL
    SELECT id + 200, 5, 99, id, N'مصروفات', N'out', DATEFROMPARTS(2026,12,21), 0, NULL,
      CONVERT(decimal(12,2),50), NULL, 2, 2, 1, 0, NULL FROM RunCases WHERE id <= 11
  ), FixtureCategory AS (
    SELECT id AS ExpINID, @tenantId AS TenantId, N'ايرادات' AS ExpINType,
      CASE id WHEN 12 THEN N'معادلة' WHEN 13 THEN N'تبس' WHEN 14 THEN N'تمويل من موظف'
        WHEN 15 THEN N'إيراد آخر للمحل' WHEN 16 THEN N'تحصيل غير ربحي' ELSE N'تحويل تسوية مستحقات موظف' END AS CatName
    FROM RunCases
  ), FixtureShift AS (SELECT 0 AS ID, 0 AS BranchID WHERE 1=0),
  FixtureSetting AS (SELECT CAST(NULL AS nvarchar(50)) AS Name, 0 AS Value WHERE 1=0),
  FixtureMap AS (SELECT 0 AS ID, 0 AS ExpINID, 0 AS EmpID, 0 AS IsActive, CAST(NULL AS nvarchar(20)) AS TxnKind WHERE 1=0),
  FixtureRegistry AS (
    SELECT 0 AS Id, 0 AS CashMoveId, @tenantId AS TenantId, CAST(NULL AS nvarchar(240)) AS TransferGroupKey,
      CAST(NULL AS nvarchar(240)) AS SourceRef, CAST(NULL AS nvarchar(240)) AS IdempotencyKey,
      CAST(NULL AS nvarchar(25)) AS Kind WHERE 1=0
  )`;
const proofFixtures = `
  , FixtureSettlement AS (
    SELECT id AS SettlementID, id+100 AS DestCashMoveID, id+200 AS SourceCashMoveID,
      id+1000 AS DestLedgerEntryID, id+2000 AS SourceLedgerEntryID,
      4 AS DestBranchID, 5 AS SourceBranchID, 1 AS EmpID, N'cash_transfer' AS SettlementType,
      CONVERT(decimal(12,2),50) AS Amount, DATEFROMPARTS(2026,12,21) AS SettlementDate,
      CASE WHEN id=6 THEN 1 ELSE 0 END AS IsVoided, CASE WHEN id=7 THEN 33 END AS ReversalOfSettlementID
    FROM RunCases WHERE id<=11
  ), FixtureLedger AS (
    SELECT id+1000 AS ID, id+100 AS CashMoveID, id AS RefID, 4 AS BranchID, 1 AS EmpID,
      N'EmpBranchSettlement' AS RefType, N'settlement' AS EntryReason, N'credit' AS EntryDirection,
      CONVERT(decimal(12,2),50) AS Amount, DATEFROMPARTS(2026,12,CASE WHEN id=3 THEN 20 ELSE 21 END) AS EntryDate,
      CASE WHEN id=2 THEN 1 ELSE 0 END AS IsVoided FROM RunCases WHERE id<=11 AND id<>4
    UNION ALL SELECT id+2000, id+200, id, 5, 1, N'EmpBranchSettlement', N'settlement', N'debit', 50,
      DATEFROMPARTS(2026,12,CASE WHEN id=9 THEN 20 ELSE 21 END), CASE WHEN id=8 THEN 1 ELSE 0 END
      FROM RunCases WHERE id<=11 AND id<>11
    UNION ALL SELECT 10001, 105, 5, 4, 1, N'EmpBranchSettlement', N'settlement', N'credit', 50, DATEFROMPARTS(2026,12,21), 0
    UNION ALL SELECT 10002, 210, 10, 5, 1, N'EmpBranchSettlement', N'settlement', N'debit', 50, DATEFROMPARTS(2026,12,21), 0
    UNION ALL SELECT 10003, 113, 113, 4, 1, N'TblCashMove', N'tip', N'credit', 50, DATEFROMPARTS(2026,12,21), 0
    UNION ALL SELECT 10004, 114, 114, 4, 1, N'TblCashMove', N'employee_funding', N'credit', 50, DATEFROMPARTS(2026,12,21), 0
  )`;

function fixtureQuery(professional: boolean) {
  const proof = professional ? professionalCashInProofSql({
    hasLedger: true, hasSettlement: true, verifiedTipSql: verifiedEmployeeTipSql('cm', 'cat'),
  }) : undefined;
  const grouping = dailyTreasuryIncomeGroupsSql('cm.BranchID = @branchId', proof)
    .trim().replace(/^WITH\s+/i, '').replace(/dbo\.(\w+)/g, (_, name: string) => {
      if (!fixtureTables[name]) throw new Error('Unexpected persistent table in fixture query');
      return fixtureTables[name];
    });
  return 'WITH ' + baseFixtures + (professional ? proofFixtures : '') + ', ' + grouping;
}

describe.runIf(process.env.PROFESSIONAL_CASH_IN_STAGING === '1')('professional treasury SQL Server proof (synthetic, read only)', () => {
  it('executes the exact incoming CTE and fails closed on stale, missing, duplicate, voided and reversing settlement evidence', async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw new Error('Missing dedicated staging credential');
    const pool = await new sql.ConnectionPool({ server: '127.0.0.1', port: 14330, database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true }, requestTimeout: 15000 }).connect();
    try {
      const row = (await pool.request().query('SELECT DB_NAME() db, SUSER_SNAME() login')).recordset[0];
      if (row?.db !== 'last132_agent' || String(row?.login).toLowerCase() !== 'drvo_agent') throw new Error('Not staging');
      setCashMoveReversalColumnsCacheForTests(true);
      const run = (isProfessional: boolean) => pool.request()
        .input('tenantId', sql.UniqueIdentifier, '00000000-0000-0000-0000-000000000001').input('branchId', sql.Int, 4)
        .query<TreasuryIncomeGroup>(fixtureQuery(isProfessional));
      const { recordset: ordinary } = await run(false); // optional tables intentionally absent, like old schemas
      const { recordset: grouped } = await run(true);
      expect(sameProfessionalCashInSnapshot(ordinary, grouped)).toBe(true);
      expect(ordinary).toHaveLength(16);
      expect(grouped).toHaveLength(16);
      expect(ordinary.reduce((sum, row) => sum + Number(row.Inflow), 0)).toBe(800);
      expect(grouped.reduce((sum, row) => sum + Number(row.Inflow), 0)).toBe(800);
      expect(ordinary.every(row => !('ProfessionalCashInKind' in row))).toBe(true);
      expect(grouped.map(row => [row.CategoryId, row.ProfessionalCashInKind]).sort((a,b) => Number(a[0])-Number(b[0]))).toEqual([
        [1, 'employee-cash-settlements'], [2,null], [3,null], [4,null], [5,null], [6,null], [7,null], [8,null],
        [9,null], [10,null], [11,null], [12,null], [13,'employee-tips'], [14,'employee-funding'],
        [15,'other-business-income'], [16,'store-non-revenue-cash-in'],
      ]);
    } finally { setCashMoveReversalColumnsCacheForTests(null); await pool.close(); }
  }, 30000);
});
