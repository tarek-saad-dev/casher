import sql from 'mssql';
import { describe, expect, it } from 'vitest';
import { setCashMoveReversalColumnsCacheForTests } from '@/lib/treasury/liveCashMoveSql';
import { buildProvenance } from '@/lib/treasury/receiptProvenance';
import { buildReceiptAudit, type ReceiptAuditInput } from '@/lib/treasury/retrospectiveReceiptAudit';
import { retrospectiveReceiptAuditSql, settlementHeaderOriginSql } from '@/lib/treasury/retrospectiveReceiptAuditSql';

describe.runIf(process.env.RETROSPECTIVE_RECEIPT_AUDIT_STAGING === '1')('receipt audit SQL Server synthetic-only', () => {
  it('reads redacted rows without a write and counts only the selected branch incoming legs', async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw new Error('Missing staging credential');
    const pool = await new sql.ConnectionPool({ server: '127.0.0.1', port: 14330, database: 'last132_agent',
      user: 'drvo_agent', password, options: { encrypt: false, trustServerCertificate: true } }).connect();
    try {
      const fingerprint = (await pool.request().query('SELECT DB_NAME() db, SUSER_SNAME() login')).recordset[0];
      if (fingerprint?.db !== 'last132_agent' || String(fingerprint?.login).toLowerCase() !== 'drvo_agent') throw new Error('Not staging');
      setCashMoveReversalColumnsCacheForTests(true);
      const commandSql = retrospectiveReceiptAuditSql(
        'cm.BranchID = @branchId AND cm.invDate >= @dateFrom AND cm.invDate <= @dateTo AND (sm.ID IS NULL OR sm.BranchID = @branchId) AND cm.IsReversed = 0',
        { hasLedger: true, hasSettlement: false, hasPayrollMirror: true }, 8,
      ).replace(/dbo\.(TreasuryMovementRegistry|TblCashMove|TblShiftMove|TblNewDay|TblPaymentMethods|TblExpINCat|TblExpCatEmpMap|TblEmpLedgerEntry|TblEmpDailyPayroll|TblEmp|TblSettingValues|Location)\b/g, 'Fixture$1');
      // Query-scoped CTEs only; the production expression and joins are unchanged apart from substituting table names.
      const tx = new sql.Transaction(pool);
      await tx.begin();
      try {
        const request = new sql.Request(tx).input('branchId', sql.Int, 1)
          .input('tenantId', sql.UniqueIdentifier, '00000000-0000-0000-0000-000000000001')
          .input('dateFrom', sql.Date, '2026-12-01').input('dateTo', sql.Date, '2026-12-21');
        [2,3,4,5,6,7,9,10].forEach((id, index) => request.input('traceId' + index, sql.Int, id));
        const result = await request.query<ReceiptAuditInput>(`
            WITH FixtureTblCashMove AS (
              SELECT ID, BranchID, ExpINID, PaymentMethodID, invType, inOut, EmpID, IsReversed,
                CONVERT(decimal(10,2), amount) AS GrandTolal, CONVERT(date, '20261221',112) AS invDate,
                1 AS BusinessDayID, 1 AS ShiftMoveID, CASE WHEN ID=10 THEN 1 ELSE 0 END AS IsEmployeePayrollIncome,
                CASE WHEN ID=11 THEN 1 ELSE 0 END AS IsPayrollDeduction, CONVERT(date,'20261201',112) AS PayrollMonth,
                CAST(NULL AS int) AS ReversalOfCashMoveId, N'not exposed' AS Notes
              FROM (VALUES
                (1,1,1,1,N'مصروفات',N'out',CAST(NULL AS int),0,100),
                (2,1,2,2,N'ايرادات',N'in',NULL,0,100),
                (3,1,3,1,N'ايرادات',N'in',NULL,0,20),
                (4,1,4,1,N'ايرادات',N'in',1,0,15),
                (5,1,5,1,N'ايرادات',N'in',NULL,0,25),
                (6,2,3,1,N'ايرادات',N'in',NULL,0,300),
                (7,1,4,1,N'ايرادات',N'in',1,0,40),
                (8,1,3,1,N'ايرادات',N'in',NULL,1,60),
                (9,1,99,99,N'ايرادات',N'in',NULL,0,5),
                (10,1,4,1,N'ايرادات',N'in',1,0,30),(11,1,1,1,N'مصروفات',N'out',1,0,30)
              ) items(ID,BranchID,ExpINID,PaymentMethodID,invType,inOut,EmpID,IsReversed,amount)
            ), FixtureTblShiftMove AS (
              SELECT 1 AS ID, 1 AS BranchID, CONVERT(date,'20261221',112) AS NewDay
            ), FixtureTblNewDay AS (
              SELECT 1 AS ID, 1 AS BranchID, CONVERT(date,'20261221',112) AS NewDay
            ), FixtureLocation AS (
              SELECT 1 AS LegacyBranchId, @tenantId AS TenantId
            ), FixtureTblExpINCat AS (
              SELECT ExpINID, CatName, ExpINType, @tenantId AS TenantId
              FROM (VALUES (1,N'تحويل بين طرق الدفع',N'مصروفات'),(2,N'تحويل بين طرق الدفع',N'ايرادات'),
                (3,N'إيراد آخر للمحل',N'ايرادات'),(4,N'تبس',N'ايرادات'),(5,N'معادلة',N'ايرادات')) v(ExpINID,CatName,ExpINType)
            ), FixtureTblPaymentMethods AS (
              SELECT PaymentID, CASE WHEN PaymentID = 99 THEN CONVERT(uniqueidentifier,'00000000-0000-0000-0000-000000000099')
                ELSE @tenantId END AS TenantId
              FROM (VALUES (1),(2),(99)) v(PaymentID)
            ), FixtureTblEmp AS (
              SELECT 1 AS EmpID, @tenantId AS TenantId
            ), FixtureTblExpCatEmpMap AS (
              SELECT 1 AS ID, 1 AS EmpID, 4 AS ExpINID, 0 AS IsActive, N'revenue' AS TxnKind
            ), FixtureTblSettingValues AS (
              SELECT N'unused' AS Name, N'0' AS Value
            ), FixtureTreasuryMovementRegistry AS (
              SELECT ID AS Id, ID AS CashMoveId, @tenantId AS TenantId, Kind, IdempotencyKey,
                N'treasury.transfer:1:audit' AS SourceRef, N'treasury.transfer:1:audit' AS TransferGroupKey
              FROM (VALUES (1,N'transfer_out',N'treasury.transfer:1:audit:out'),(2,N'transfer_in',N'treasury.transfer:1:audit:in')) v(ID,Kind,IdempotencyKey)
            ), FixtureTblEmpDailyPayroll AS (
              SELECT 75 AS ID, 1 AS BranchID, 1 AS EmpID, CONVERT(date,'20261221',112) AS WorkDate,
                CONVERT(decimal(12,2),30) AS DailyWage, N'PostedToCashMove' AS Status,
                11 AS CashMoveID, 10 AS EmployeeIncomeCashMoveID
            ), FixtureTblEmpLedgerEntry AS (
              SELECT ID, CashMoveID, CashMoveID AS RefID, N'TblCashMove' AS RefType, 1 AS EmpID, 1 AS BranchID,
                N'credit' AS EntryDirection, N'tip' AS EntryReason, 0 AS IsVoided,
                CONVERT(decimal(12,2), amount) AS Amount, CONVERT(date,'20261221',112) AS EntryDate
              FROM (VALUES (10,4,15),(11,7,40),(12,7,40)) v(ID,CashMoveID,amount)
            )
            ${commandSql}
          `);
        const audited = buildReceiptAudit(result.recordset)!;
        const trace = buildProvenance([2,4,6,7,10], result.recordset, [{ movementId: 4, candidateCount: 1, reciprocalCandidateId: 90 }], true);
        expect(trace).toMatchObject([
          { id: 2, available: true, registryKind: 'registered-transfer' },
          { id: 4, available: true, ledgerKind: 'tip', ledgerId: 10, deductionCandidate: { proven: false } },
          { id: 6, available: false }, { id: 7, ledgerCount: 2, ledgerId: null },
          { id: 10, payrollMirror: { kind: 'legacy-payroll-mirror', referenceId: 75, outgoingId: 11 } },
        ]);
        expect(audited.totalCents).toBe(23500);
        expect(audited.rows[1]).toMatchObject({ id: 9, categoryId: null, methodId: null, amountCents: 500 });
        expect(audited.rows.map(r => [r.id, r.treatment, r.evidence?.id ?? null])).toEqual([
          [10,'employee-mirror-review',null], [9,'unresolved-review',null], [7,'employee-mirror-review',null], [5,'deduction-offset-review',null], [4,'employee-tips',10],
          [3,'other-business-income',null], [2,'internal-payment-transfer',1],
        ]);
        expect(Object.keys(result.recordset[0]).some(key => /note|name/i.test(key))).toBe(false);
      } finally { await tx.rollback(); }
    } finally { setCashMoveReversalColumnsCacheForTests(null); await pool.close(); }
  }, 30000);
  it('accepts the exact active header origin only, not same-amount, wrong tenant, reversal, or duplicate links', async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw new Error('Missing staging credential');
    const pool = await new sql.ConnectionPool({ server:'127.0.0.1', port:14330, database:'last132_agent',
      user:'drvo_agent', password, options:{ encrypt:false, trustServerCertificate:true } }).connect();
    try {
      const db = (await pool.request().query('SELECT DB_NAME() db, SUSER_SNAME() login')).recordset[0];
      if (db?.db !== 'last132_agent' || String(db?.login).toLowerCase() !== 'drvo_agent') throw new Error('Not staging');
      const origin = settlementHeaderOriginSql.replaceAll('dbo.TblEmpBranchSettlement', 'Headers')
        .replaceAll('dbo.TblEmp', 'Employees').replaceAll('dbo.Location', 'Locations');
      const {recordset} = await pool.request().input('branchId',sql.Int,4).input('tenantId',sql.Int,1).query(`
        WITH Cash AS (
          SELECT id, 1 AS EmpID, N'ايرادات' AS invType, N'in' AS inOut, 50 AS GrandTolal,
            DATEFROMPARTS(2026,12,21) AS invDate FROM (VALUES (1),(2),(3),(4),(5)) v(id)
        ), Employees AS (SELECT 1 AS EmpID, 1 AS TenantId),
        Locations AS (SELECT 5 AS LegacyBranchId, 1 AS TenantId),
        Headers AS (
          SELECT v.*, 4 AS DestBranchID, 1 AS EmpID, N'cash_transfer' AS SettlementType, 50 AS Amount,
            DATEFROMPARTS(2026,12,21) AS SettlementDate FROM
            (VALUES (11,1,5,0,NULL),(12,9,5,0,NULL),(13,3,8,0,NULL),
                    (14,4,5,0,12),(15,5,5,0,NULL),(16,5,5,0,NULL))
              v(SettlementID,DestCashMoveID,SourceBranchID,IsVoided,ReversalOfSettlementID)
        )
        SELECT cm.id, headerOrigin.SettlementHeaderId FROM Cash cm ${origin} ORDER BY cm.id;
      `);
      expect(recordset.map(row=>row.SettlementHeaderId)).toEqual([11,null,null,null,null]);
      expect(buildProvenance([1], recordset)[0]).toMatchObject({
        settlementHeader: {kind:'employee-settlement-header', referenceId:11, scope:'origin-only'},
      });
    } finally { await pool.close(); }
  },30000);

});
