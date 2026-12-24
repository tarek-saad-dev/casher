import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import sql from 'mssql';
import { NextRequest } from 'next/server';
import { dailySaleProductTypeSql, dailySaleProductTypeWithVerifiedCutServicesSql, dailyTreasuryIncomeSql, operationalSettlementSql } from '@/lib/treasury/dailyIncomeSql';
import { buildDailyTreasuryIncomeSources } from '@/lib/treasury/incomeBreakdown';
import { liveCashMovePredicate, primeCashMoveReversalColumnsCache } from '@/lib/treasury/liveCashMoveSql';

type Sample = { branchId: number; tenantId: string; day: string };
type ShiftSample = { shiftId: number; userId: number };
type DaySample = { businessDay: string };
type Scope = { day?: string; shift?: ShiftSample; businessDay?: string };

const context = vi.hoisted(() => ({
  pool: null as import('mssql').ConnectionPool | null,
  branch: null as { branchId: number; tenantId: string; canViewReports: boolean } | null,
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', async () => ({
  sql: (await import('mssql')).default,
  getPool: async () => {
    if (!context.pool) throw new Error('Staging pool not initialized');
    return context.pool;
  },
}));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: async (p: string) => ({ ok: p === '/treasury/daily', roles: ['admin'], isSuperAdmin: false }),
  isAuthResult: (value: { ok?: boolean }) => value.ok === true,
}));
vi.mock('@/lib/branch', () => ({
  requireActiveBranchContext: async () => context.branch,
  isActiveBranchContext: (branch: unknown) => Boolean(branch),
}));
// Test the actual daily summary and income source SQL, not optional P&L enrichment.
vi.mock('@/lib/accounting/financialReportFlags', () => ({ isFinancialReportClassificationEnabled: () => false }));

const cents = (value: number) => Math.round(Number(value) * 100);

describe.runIf(process.env.DAILY_TREASURY_INCOME_STAGING === '1')('daily treasury source acceptance (read-only staging)', () => {
  beforeAll(async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw new Error('Missing dedicated staging SQL credential');
    const pool = new sql.ConnectionPool({
      server: '127.0.0.1', port: 14330, database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true, enableArithAbort: true },
      connectionTimeout: 15000, requestTimeout: 45000, pool: { max: 2, min: 0 },
    });
    context.pool = pool;
    await pool.connect();
    const identity = (await pool.request().query('SELECT DB_NAME() db, SUSER_SNAME() login')).recordset[0];
    if (identity?.db !== 'last132_agent' || String(identity?.login).toLowerCase() !== 'drvo_agent') {
      throw new Error('Unexpected staging SQL identity');
    }
    await primeCashMoveReversalColumnsCache(pool);
  }, 30000);

  afterAll(async () => { await context.pool?.close(); context.pool = null; });

  it('executes the exact classification expressions against read-only SQL Server fixtures', async () => {
    const fixtures = await context.pool!.request().query(`
      SELECT ${dailySaleProductTypeSql()} AS kind
      FROM (VALUES (1,N'',N'serv',N'pro'), (2,N' serv ',N'pro',N'pro'),
                   (3,N'',N'pro',N'serv'), (4,N'',NULL,NULL)) fixture(id, detailType, catalogType, categoryType)
      CROSS APPLY (SELECT fixture.detailType AS ProType) d
      CROSS APPLY (SELECT fixture.catalogType AS ProType) p
      CROSS APPLY (SELECT fixture.categoryType AS CatType) cat
      ORDER BY fixture.id;

      WITH Settings AS (
        SELECT * FROM (VALUES (N'SplitIncomeCatID',11),(N'SplitClearingMethodID',22)) fixture(Name, Value)
      )
      SELECT ${operationalSettlementSql().replaceAll('dbo.TblSettingValues', 'Settings')} AS settlement
      FROM (VALUES
        (1,N'ايرادات',N'in',11,22,N'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط',N'تحويل'),
        (2,N'ايرادات',N'out',11,22,N'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط',N'تحويل'),
        (3,N'ايرادات',N'in',44,22,N'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط',N'تحويل'),
        (4,N'ايرادات',N'in',11,33,N'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط',N'تحويل'),
        (5,N'ايرادات',N'in',11,22,N'إلغاء فاتورة 17 - عكس تسوية الدفع المختلط - تعليق',N'تحويل'),
        (6,N'ايرادات',N'in',11,22,N'إلغاء فاتورة س17 - عكس تسوية الدفع المختلط',N'تحويل'),
        (7,N'ايرادات',N'in',11,33,N'تسوية فاتورة 17 - حساب التسوية إلى نقدي',N'تحويل')
      ) cm(id, invType, inOut, ExpINID, PaymentMethodID, Notes, category)
      CROSS APPLY (SELECT cm.category AS CatName) cat
      ORDER BY cm.id;
    `);
    const [types, settlements] = fixtures.recordsets as unknown as [{ kind: string | null }[], { settlement: number }[]];
    expect(types.map(row => row.kind)).toEqual(['pro','serv','pro',null]);
    expect(settlements.map(row => row.settlement)).toEqual([1,0,0,0,0,0,1]);
    console.log('Daily treasury SQL Server synthetic classification fixtures: PASS');
  });

  it('uses the audited CUT booking types only on positively matched uncategorized catalog rows', async () => {
    const fixtures = await context.pool!.request().query<{ kind: string | null }>(`
      SELECT ${dailySaleProductTypeWithVerifiedCutServicesSql()} AS kind
      FROM (VALUES
        (1,N'CASHER_BOOT',1047,N'Fade Cut',N'',NULL,NULL,'20261201'),
        (2,N'CASHER_BOOT',1049,N'Advanced Cut',NULL,N'unknown',NULL,'20261221'),
        (3,N'CASHER_BOOT',1050,N'Wavy Styling',NULL,NULL,NULL,'20261221'),
        (4,N'CASHER_BOOT',1077,N'Onix Argan Medium Hair Protein',NULL,NULL,NULL,'20261221'),
        (5,N'CASHER_BOOT',1078,N'Styling',NULL,NULL,NULL,'20261221'),
        (6,N'OTHER',1078,N'Styling',NULL,NULL,NULL,'20261221'),
        (7,N'CASHER_BOOT',1078,N'Styling',N'product',NULL,NULL,'20261221'),
        (8,N'CASHER_BOOT',1078,N'Styling',NULL,N'pro',NULL,'20261221'),
        (9,N'CASHER_BOOT',1078,N'Styling',NULL,NULL,N'pro','20261221'),
        (10,NULL,NULL,NULL,NULL,NULL,NULL,'20261221'),
        (11,N'CASHER_BOOT',1078,N'Other',NULL,NULL,NULL,'20261221'),
        (12,N'CASHER_BOOT',1078,N'Styling',NULL,NULL,NULL,'20261130'),
        (13,N'CASHER_BOOT',3000,N'Styling',NULL,NULL,NULL,'20261221'),
        (14,N'CASHER_BOOT',1078,N'Styling',N'serv',NULL,NULL,'20261221'),
        (15,N'CASHER_BOOT',1078,N'Styling',N'unknown',N'pro',NULL,'20261221'),
        (16,N'CASHER_BOOT',1078,N'Styling',NULL,NULL,NULL,'20261201'),
        (17,N'CASHER_BOOT',1078,N'Styling',NULL,NULL,NULL,'20261130'),
        (18,N'CASHER_BOOT',1057,N'Full Highlights',NULL,NULL,NULL,'20261223'),
        (19,N'CASHER_BOOT',9999,N'New typed service',NULL,NULL,N'service','20261223'),
        (20,N'CASHER_BOOT',9999,N'New typed service',NULL,N'services',NULL,'20261223'),
        (21,N'CASHER_BOOT',9999,N'Conflict',NULL,N'serv',N'pro','20261223'),
        (22,N'CASHER_BOOT',1057,N'Full Highlights',N'pro',N'serv',N'serv','20261223'),
        (23,N'OTHER',9999,N'Other typed',NULL,NULL,N'serv','20261223')
      ) fixture(id, tenantCode, productId, productName, detailType, catalogType, categoryType, receiptDate)
      CROSS APPLY (SELECT fixture.detailType AS ProType) d
      CROSS APPLY (SELECT fixture.productId AS ProID, fixture.productName AS ProName, fixture.catalogType AS ProType) p
      CROSS APPLY (SELECT fixture.categoryType AS CatType) cat
      CROSS APPLY (SELECT fixture.tenantCode AS Code) tenant
      CROSS APPLY (SELECT CONVERT(date, '20261120', 112) AS invDate) h
      CROSS APPLY (
        SELECT TOP (1) receipts.invDate AS LatestReceiptDate
        FROM (VALUES (h.invDate, 0), (CONVERT(date, fixture.receiptDate, 112), 1)) receipts(invDate, inSelectedScope)
        WHERE receipts.inSelectedScope = 1
        ORDER BY receipts.invDate DESC
      ) scopedReceipt
      ORDER BY fixture.id;
    `);
    expect(fixtures.recordset.map(row => row.kind)).toEqual([
      'serv','serv','serv','serv','serv',null,'product','pro','pro',null,null,null,null,'serv','unknown','serv',null,
      'serv','serv','serv',null,'pro',null,
    ]);
    const scope = 'cm.BranchID = @branchId AND cm.invDate >= @dateFrom AND sm.ID = @shiftMoveId';
    const scopedSql = dailyTreasuryIncomeSql(scope);
    expect(scopedSql.split('SELECT TOP (1) cm.invDate AS LatestReceiptDate')[1]).toContain(
      "WHERE " + scope + " AND cm.inOut = N'in' AND cm.invID = h.invID AND cm.invType = h.invType",
    );
    const amounts = [180, 4470, 100, 900, 25];
    const rows = amounts.map((amount, index) => ({
      InvoiceId: index + 1, InvoiceType: 'مبيعات', Inflow: amount, CategoryId: null, CategoryName: null,
      EmployeeId: null, EmployeeName: null, PayrollIncome: null, EmployeeTxnKind: null, UnnamedMoveId: null,
    }));
    const lines = amounts.map((amount, index) => ({
      InvoiceId: index + 1, InvoiceType: 'مبيعات', DetailId: index + 1, ProductId: null, ProductName: null,
      ProductType: fixtures.recordset[index].kind, EmployeeId: 1, EmployeeName: null, LineNet: amount,
    }));
    expect(buildDailyTreasuryIncomeSources(rows, lines, 5675)).toEqual([
      { key: 'services', label: 'خدمات الصنايعية', amount: 5675 },
    ]);
  });

  it('reconciles the actual endpoint and existing totals on nonempty staged incoming movements', async () => {
    const pool = context.pool!;
    const { GET } = await import('@/app/api/treasury/daily-summary/route');
    const live = liveCashMovePredicate('cm');
    const samples = await pool.request().query<Sample>(`
      WITH BranchTenant AS (
        SELECT DISTINCT loc.LegacyBranchId AS BranchID, loc.TenantId
        FROM dbo.Location loc
        JOIN dbo.Tenant tenant ON tenant.TenantId = loc.TenantId AND tenant.Status = N'active'
        WHERE loc.Status = N'active' AND loc.LegacyBranchId IS NOT NULL
      ), UnambiguousBranch AS (
        SELECT BranchID FROM BranchTenant GROUP BY BranchID HAVING COUNT(*) = 1
      )
      SELECT TOP (2) cm.BranchID AS branchId, bt.TenantId AS tenantId,
        CONVERT(char(10), cm.invDate, 23) AS day
      FROM dbo.TblCashMove cm
      JOIN UnambiguousBranch ub ON ub.BranchID = cm.BranchID
      JOIN BranchTenant bt ON bt.BranchID = cm.BranchID
      LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID
      WHERE cm.invDate <= CONVERT(date, GETUTCDATE()) AND cm.inOut = N'in'
        AND (sm.ID IS NULL OR sm.BranchID = cm.BranchID) AND ${live}
      GROUP BY cm.BranchID, bt.TenantId, cm.invDate
      HAVING SUM(cm.GrandTolal) > 0
      ORDER BY cm.invDate DESC, cm.BranchID ASC;
    `);
    if (!samples.recordset.length) throw new Error('No nonempty staging sample; real-row acceptance NOT VERIFIED');

    let dates = 0, shifts = 0, businessDays = 0;
    for (const sample of samples.recordset) {
      context.branch = { branchId: sample.branchId, tenantId: String(sample.tenantId), canViewReports: true };
      const options = await pool.request().input('branch', sql.Int, sample.branchId).input('date', sql.Date, sample.day).query(`
        SELECT TOP (1) sm.ID AS shiftId, sm.UserID AS userId
        FROM dbo.TblCashMove cm
        JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID AND sm.BranchID = cm.BranchID
        WHERE cm.BranchID = @branch AND cm.invDate = @date AND cm.inOut = N'in'
          AND sm.UserID > 0 AND ${live}
        GROUP BY sm.ID, sm.UserID HAVING SUM(cm.GrandTolal) > 0 ORDER BY sm.ID DESC;
        SELECT TOP (1) CONVERT(char(10), COALESCE(bd.NewDay, sm.NewDay), 23) AS businessDay
        FROM dbo.TblCashMove cm
        LEFT JOIN dbo.TblShiftMove sm ON sm.ID = cm.ShiftMoveID AND sm.BranchID = cm.BranchID
        LEFT JOIN dbo.TblNewDay bd ON bd.ID = cm.BusinessDayID AND bd.BranchID = cm.BranchID
        WHERE cm.BranchID = @branch AND cm.invDate = @date AND cm.inOut = N'in'
          AND (bd.ID IS NOT NULL OR (cm.BusinessDayID IS NULL AND sm.NewDay IS NOT NULL)) AND ${live}
        GROUP BY COALESCE(bd.NewDay, sm.NewDay) HAVING SUM(cm.GrandTolal) > 0
        ORDER BY COALESCE(bd.NewDay, sm.NewDay) DESC;
      `);
      const [shiftOptions, businessDayOptions] = options.recordsets as unknown as [ShiftSample[], DaySample[]];
      const scopes: Scope[] = [
        { day: sample.day },
        ...(shiftOptions[0] ? [{ day: sample.day, shift: shiftOptions[0] }] : []),
        ...(businessDayOptions[0] ? [{ businessDay: businessDayOptions[0].businessDay }] : []),
      ];
      for (const scope of scopes) {
        const independentlySummed = await pool.request()
          .input('branch', sql.Int, sample.branchId)
          .input('date', sql.Date, scope.day ?? null)
          .input('shift', sql.Int, scope.shift?.shiftId ?? null)
          .input('user', sql.Int, scope.shift?.userId ?? null)
          .input('day', sql.Date, scope.businessDay ?? null)
          .query<{ incoming: number; outgoing: number; rows: number }>(`
            SELECT ISNULL(SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END), 0) AS incoming,
                   ISNULL(SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END), 0) AS outgoing,
                   COUNT(cm.ID) AS rows
            FROM dbo.TblCashMove cm
            LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
            LEFT JOIN dbo.TblNewDay bd ON bd.ID = cm.BusinessDayID AND bd.BranchID = cm.BranchID
            WHERE cm.BranchID = @branch AND (sm.ID IS NULL OR sm.BranchID = @branch) AND ${live}
              AND (@date IS NULL OR cm.invDate = @date)
              AND (@shift IS NULL OR sm.ID = @shift)
              AND (@user IS NULL OR sm.UserID = @user)
              AND (@day IS NULL OR bd.NewDay = @day OR (cm.BusinessDayID IS NULL AND sm.BranchID = @branch AND sm.NewDay = @day));
          `);
        const expected = independentlySummed.recordset[0];
        // Optional derived scopes can net to zero after reversals; don't count those as real acceptance.
        if (!(cents(expected.incoming) > 0)) continue;

        const params = new URLSearchParams({ branchId: '2147483647', includeIncomeSources: '1' });
        if (scope.day) { params.set('dateFrom', scope.day); params.set('dateTo', scope.day); }
        if (scope.shift) { params.set('shiftMoveId', String(scope.shift.shiftId)); params.set('userId', String(scope.shift.userId)); }
        if (scope.businessDay) params.set('newDay', scope.businessDay);
        const response = await GET(new NextRequest('http://localhost/api/treasury/daily-summary?' + params));
        expect(response.status).toBe(200);
        const { summary, incomeSources } = await response.json();
        // Assertions expose boolean results only: no sample branch, date, user, rows, or amounts in output.
        expect(cents(summary.totalInflow) === cents(expected.incoming), 'existing incoming card').toBe(true);
        expect(cents(summary.totalOutflow) === cents(expected.outgoing), 'existing outgoing card').toBe(true);
        expect(summary.transactionCount === Number(expected.rows), 'existing transaction count').toBe(true);
        expect(Array.isArray(incomeSources) && incomeSources.length > 0, 'real staged sources').toBe(true);
        expect(incomeSources.reduce((sum: number, row: { amount: number }) => sum + cents(row.amount), 0) === cents(expected.incoming), 'reconciled sources').toBe(true);
        const summaryUntyped = (incomeSources as Array<{ key: string; amount: number }>)
          .find(row => row.key === 'assigned-untyped')?.amount ?? 0;
        params.set('includeUntypedInvoiceEvidence', '1');
        params.set('expectedBranchId', String(sample.branchId));
        const evidenceResponse = await GET(new NextRequest('http://localhost/api/treasury/daily-summary?' + params));
        expect(evidenceResponse.status, 'authorized evidence on the same staging scope').toBe(200);
        const detail = await evidenceResponse.json();
        // Do not emit invoice IDs, item names, amounts or raw staging records in CI output.
        expect(
          detail.branchId === sample.branchId
          && cents(detail.amount) === cents(summaryUntyped)
          && Array.isArray(detail.lines)
          && detail.lines.reduce((sum: number, row: { amount: number }) => sum + cents(row.amount), 0) === cents(summaryUntyped),
          'evidence matches exact assigned-untyped source and line cents',
        ).toBe(true);
        if (scope.shift) shifts++;
        else if (scope.businessDay) businessDays++;
        else dates++;
      }
    }
    expect(dates > 0, 'at least one nonempty date sample').toBe(true);
    console.log('Daily treasury staging reconciliations (scopes only): date=%s shift/user=%s business-day=%s', dates, shifts, businessDays);
  }, 120000);
});
