import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { periodTreasuryLivePolicySql, TREASURY_PERIOD_LIVE_FROM } from '@/lib/treasury/periodTreasuryLivePolicySql';
import { buildTreasuryIncomeBreakdown } from '@/lib/treasury/incomeBreakdown';
import { resolveLegacyBranchTenantId, tenantIdForBranchContext } from '@/platform/masterData/tenantScope';
import { isTenantContextError, TenantContextError } from '@/platform/tenant/tenantContext';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';

/**
 * GET /api/treasury/period-summary
 *
 * Returns a per-day aggregated treasury summary for a date range.
 *
 * Query params:
 *   dateFrom  YYYY-MM-DD  (required)
 *   dateTo    YYYY-MM-DD  (required)
 *   userId    number | undefined
 *
 * Response shape: TreasuryPeriodSummaryResponse (see types/treasury.ts)
 */
function isPeriodDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '1900-01-01') return false;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export async function GET(request: NextRequest) {
  try {
    // PHASE1D: never trust browser branchId — always filter by the session's active branch
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const db = await getPool();
    const sp = request.nextUrl.searchParams;

    const dateFrom = sp.get('dateFrom');
    const dateTo   = sp.get('dateTo');
    const userIdRaw = sp.get('userId');
    const userId   = userIdRaw && userIdRaw !== 'all' ? parseInt(userIdRaw) : null;

    if (!dateFrom || !dateTo || sp.getAll('dateFrom').length !== 1 || sp.getAll('dateTo').length !== 1 || sp.getAll('userId').length > 1 || !isPeriodDate(dateFrom) || !isPeriodDate(dateTo) || dateFrom > dateTo) {
      return NextResponse.json(
        { error: 'الفترة المطلوبة غير صالحة' },
        { status: 400 }
      );
    }

    if (userId !== null && (!/^\d+$/.test(userIdRaw ?? '') || !Number.isSafeInteger(userId) || userId <= 0 || userId > 2147483647)) {
      return NextResponse.json({ error: 'المستخدم غير صالح' }, { status: 400 });
    }

    const tenantId = await tenantIdForBranchContext(branch, db);
    // Legacy cash rows carry BranchID, not TenantID. Prove this active branch
    // has exactly one active tenant owner before returning any monetary rows.
    if (await resolveLegacyBranchTenantId(branch.branchId, db) !== tenantId) {
      throw new TenantContextError('TENANT_CONTEXT_UNRESOLVED', 'Treasury branch tenant ownership mismatch');
    }

    // ── 1. Load all payment methods ────────────────────────────────────────
    const pmResult = await db.request().query(`
      SELECT PaymentID, ISNULL(PaymentMethod, N'طريقة دفع غير محددة') AS PaymentMethod
      FROM dbo.TblPaymentMethods
      ORDER BY PaymentID ASC
    `);

    const paymentMethods: { id: number; name: string }[] = pmResult.recordset.map((r: any) => ({
      id:   r.PaymentID,
      name: r.PaymentMethod,
    }));

    // ── 2. Build where clause for cash-move query ───────────────────────────
    let whereConditions = [
      'cm.BranchID = @branchId',
      'cm.invDate >= @dateFrom',
      'cm.invDate <= @dateTo',
      '(sm.ID IS NULL OR sm.BranchID = @branchId)',
      periodTreasuryLivePolicySql(),
    ];
    const req2 = db.request()
      .input('branchId', sql.Int, branch.branchId)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .input('dateFrom', sql.Date, dateFrom)
      .input('dateTo',   sql.Date, dateTo)
      .input('livePeriodFrom', sql.Date, TREASURY_PERIOD_LIVE_FROM);

    if (userId !== null) {
      whereConditions.push('sm.UserID = @userId');
      req2.input('userId', sql.Int, userId);
    }

    const whereClause = whereConditions.join(' AND ');

    // ── 3. Per-day × per-payment-method aggregation ─────────────────────────
    //    Uses cm.invDate as the day key (consistent with /treasury/daily).
    //    NULL PaymentMethodID is kept as NULL so it maps to "unknown" later.
    const rawQuery = `
      SELECT
        CONVERT(date, cm.invDate) AS DayDate,
        cm.PaymentMethodID,
        SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END) AS Inflow,
        SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END) AS Outflow,
        COUNT(cm.ID) AS TxCount,
        cm.invType AS InvoiceType,
        CASE WHEN cm.inOut = N'in' AND (cm.invType IN (N'مبيعات', N'مبيعات بالكارت') OR cat.ExpINID IS NULL) THEN cm.invID END AS InvoiceId,
        cm.ExpINID AS CategoryId,
        cat.CatName AS CategoryName,
        cm.IsEmployeePayrollIncome AS PayrollIncome,
        employeeMap.TxnKind AS EmployeeTxnKind,
        employee.EmpID AS EmployeeId,
        employee.EmpName AS EmployeeName,
        CASE WHEN cm.inOut = N'in' AND NULLIF(LTRIM(RTRIM(cat.CatName)), N'') IS NULL
          AND (cm.invType NOT IN (N'مبيعات', N'مبيعات بالكارت') OR cm.invType IS NULL OR cm.invID IS NULL) THEN cm.ID END AS UnnamedMoveId
      FROM dbo.TblCashMove cm
      LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
      LEFT JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID
        AND cat.TenantId = @tenantId
      OUTER APPLY (
        SELECT TOP (1) m.TxnKind, m.EmpID
        FROM dbo.TblExpCatEmpMap m
        INNER JOIN dbo.TblEmp e ON e.EmpID = m.EmpID
          AND e.TenantId = @tenantId
        WHERE cm.inOut = N'in' AND m.ExpINID = cat.ExpINID AND m.IsActive = 1
        ORDER BY m.ID DESC
      ) employeeMap
      LEFT JOIN dbo.TblEmp employee ON employee.EmpID = COALESCE(NULLIF(cm.EmpID, 0), employeeMap.EmpID)
        AND employee.TenantId = @tenantId
      WHERE ${whereClause}
      GROUP BY CONVERT(date, cm.invDate), cm.PaymentMethodID, cm.invType,
        CASE WHEN cm.inOut = N'in' AND (cm.invType IN (N'مبيعات', N'مبيعات بالكارت') OR cat.ExpINID IS NULL) THEN cm.invID END,
        cm.ExpINID, cat.CatName, cm.IsEmployeePayrollIncome, employeeMap.TxnKind, employee.EmpID, employee.EmpName,
        CASE WHEN cm.inOut = N'in' AND NULLIF(LTRIM(RTRIM(cat.CatName)), N'') IS NULL
          AND (cm.invType NOT IN (N'مبيعات', N'مبيعات بالكارت') OR cm.invType IS NULL OR cm.invID IS NULL) THEN cm.ID END
      ORDER BY DayDate ASC, cm.PaymentMethodID ASC;

      -- Only invoice lines linked to actual incoming cash in the exact selected scope.
      -- EXISTS prevents payment-method and split-payment rows from multiplying lines.
      SELECT h.invType AS InvoiceType, h.invID AS InvoiceId,
        d.ID AS DetailId, d.ProID AS ProductId, p.ProName AS ProductName,
        COALESCE(NULLIF(LTRIM(RTRIM(d.ProType)), N''), p.ProType) AS ProductType,
        d.EmpID AS EmployeeId, e.EmpName AS EmployeeName,
        CASE WHEN ISNULL(d.SValue, 0) > 0 THEN ISNULL(d.SValue, 0) - ISNULL(d.DisVal, 0)
             ELSE ISNULL(d.Qty, 1) * ISNULL(d.SPrice, 0) - ISNULL(d.DisVal, 0) END AS LineNet
      FROM dbo.TblinvServHead h
      INNER JOIN dbo.TblinvServDetail d ON d.invID = h.invID AND d.invType = h.invType
      LEFT JOIN dbo.TblPro p ON p.ProID = d.ProID
        AND p.TenantId = @tenantId
      LEFT JOIN dbo.TblEmp e ON e.EmpID = d.EmpID
        AND e.TenantId = @tenantId
      WHERE h.BranchID = @branchId
        AND h.invType IN (N'مبيعات', N'مبيعات بالكارت')
        AND EXISTS (
          SELECT 1 FROM dbo.TblCashMove cm
          LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
          WHERE ${whereClause} AND cm.inOut = N'in' AND cm.invID = h.invID AND cm.invType = h.invType
        )
      ORDER BY h.invType, h.invID, d.ID;
    `;

    const rawResult = await req2.query(rawQuery);
    const resultSets = rawResult.recordsets as unknown as [
      import('@/lib/treasury/incomeBreakdown').TreasuryIncomeGroup[],
      import('@/lib/treasury/incomeBreakdown').TreasurySaleLine[],
    ];
    const incomeBreakdown = buildTreasuryIncomeBreakdown(resultSets[0], resultSets[1]);

    // ── 4. Load TblNewDay status for the range ─────────────────────────────
    const dayStatusResult = await db.request()
      .input('dateFrom', sql.Date, dateFrom)
      .input('dateTo',   sql.Date, dateTo)
      .input('branchId', sql.Int, branch.branchId)
      .query(`
        SELECT NewDay, Status
        FROM dbo.TblNewDay
        WHERE NewDay >= @dateFrom AND NewDay <= @dateTo AND BranchID = @branchId
      `);

    const dayStatusMap: Record<string, number> = {};
    for (const row of dayStatusResult.recordset) {
      const key = row.NewDay instanceof Date
        ? row.NewDay.toISOString().split('T')[0]
        : String(row.NewDay).split('T')[0];
      dayStatusMap[key] = row.Status;
    }

    // ── 5. Group raw rows into per-day buckets ─────────────────────────────
    const dayMap: Record<string, {
      totalIncome: number;
      totalExpense: number;
      transactionsCount: number;
      paymentTotals: Record<string, number>;   // pmId (string) → net
      paymentInflow: Record<string, number>;
      paymentOutflow: Record<string, number>;
    }> = {};

    for (const row of rawResult.recordset as any[]) {
      const dateKey: string = row.DayDate instanceof Date
        ? row.DayDate.toISOString().split('T')[0]
        : String(row.DayDate).split('T')[0];

      if (!dayMap[dateKey]) {
        dayMap[dateKey] = {
          totalIncome: 0,
          totalExpense: 0,
          transactionsCount: 0,
          paymentTotals: {},
          paymentInflow: {},
          paymentOutflow: {},
        };
      }

      const inflow  = Number(row.Inflow)  || 0;
      const outflow = Number(row.Outflow) || 0;
      const net     = inflow - outflow;
      const pmKey   = row.PaymentMethodID !== null && row.PaymentMethodID !== undefined
        ? String(row.PaymentMethodID)
        : 'null';

      const d = dayMap[dateKey];
      d.totalIncome       += inflow;
      d.totalExpense      += outflow;
      d.transactionsCount += Number(row.TxCount) || 0;

      d.paymentTotals[pmKey]  = (d.paymentTotals[pmKey]  || 0) + net;
      d.paymentInflow[pmKey]  = (d.paymentInflow[pmKey]  || 0) + inflow;
      d.paymentOutflow[pmKey] = (d.paymentOutflow[pmKey] || 0) + outflow;
    }

    // ── 6. Build sorted day rows (base, no MTD yet) ────────────────────────
    const sortedDateKeys = Object.keys(dayMap).sort();

    // ── 6b. Determine unique months that appear in the result ──────────────
    //   For each month, we need data from YYYY-MM-01 to the last day of that
    //   month that appears in our result set. We query the DB once per month
    //   so that the MTD is always "from the 1st of the month", regardless of
    //   the user's dateFrom filter.
    const uniqueMonths = [...new Set(sortedDateKeys.map(d => d.slice(0, 7)))]; // ['2026-05', '2026-06']

    // mtdMap[dateKey] = { income, expense, paymentTotals }
    const mtdMap: Record<string, {
      income: number;
      expense: number;
      paymentTotals: Record<string, number>;
    }> = {};

    for (const monthStr of uniqueMonths) {
      const monthStart = `${monthStr}-01`;
      // Last day of this month that exists in our result
      const daysInMonth = sortedDateKeys.filter(d => d.startsWith(monthStr));
      const monthEnd = daysInMonth[daysInMonth.length - 1];

      // Query cumulative data for this month from its 1st day
      let mtdWhereConditions = [
        'cm.BranchID = @mtdBranchId',
        'cm.invDate >= @mtdFrom',
        'cm.invDate <= @mtdTo',
        '(sm.ID IS NULL OR sm.BranchID = @mtdBranchId)',
        periodTreasuryLivePolicySql(),
      ];
      const mtdReq = db.request()
        .input('mtdBranchId', sql.Int, branch.branchId)
        .input('mtdFrom', sql.Date, monthStart)
        .input('mtdTo',   sql.Date, monthEnd)
        .input('livePeriodFrom', sql.Date, TREASURY_PERIOD_LIVE_FROM);

      if (userId !== null) {
        mtdWhereConditions.push('sm.UserID = @mtdUserId');
        mtdReq.input('mtdUserId', sql.Int, userId);
      }

      const mtdWhere = mtdWhereConditions.join(' AND ');

      const mtdRaw = await mtdReq.query(`
        SELECT
          CONVERT(date, cm.invDate) AS DayDate,
          cm.PaymentMethodID,
          SUM(CASE WHEN cm.inOut = N'in'  THEN cm.GrandTolal ELSE 0 END) AS Inflow,
          SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END) AS Outflow
        FROM dbo.TblCashMove cm
        LEFT JOIN dbo.TblShiftMove sm ON cm.ShiftMoveID = sm.ID
        WHERE ${mtdWhere}
        GROUP BY CONVERT(date, cm.invDate), cm.PaymentMethodID
        ORDER BY DayDate ASC
      `);

      // Build running cumulative per day within this month.
      // Store inflow & outflow SEPARATELY per PM per day so that
      // net = runPmInflow[pmk] - runPmOutflow[pmk]  (matches /treasury/daily logic exactly)
      let runIncome  = 0;
      let runExpense = 0;
      const runPmInflow:  Record<string, number> = {};
      const runPmOutflow: Record<string, number> = {};

      // Group mtdRaw rows by date, keeping inflow/outflow split per PM
      const mtdByDate: Record<string, {
        income: number;
        expense: number;
        pmInflow:  Record<string, number>;
        pmOutflow: Record<string, number>;
      }> = {};

      for (const row of mtdRaw.recordset as any[]) {
        const dk: string = row.DayDate instanceof Date
          ? row.DayDate.toISOString().split('T')[0]
          : String(row.DayDate).split('T')[0];
        if (!mtdByDate[dk]) mtdByDate[dk] = { income: 0, expense: 0, pmInflow: {}, pmOutflow: {} };
        const inf = Number(row.Inflow)  || 0;
        const out = Number(row.Outflow) || 0;
        const pmk = row.PaymentMethodID != null ? String(row.PaymentMethodID) : 'null';
        mtdByDate[dk].income  += inf;
        mtdByDate[dk].expense += out;
        mtdByDate[dk].pmInflow[pmk]  = (mtdByDate[dk].pmInflow[pmk]  || 0) + inf;
        mtdByDate[dk].pmOutflow[pmk] = (mtdByDate[dk].pmOutflow[pmk] || 0) + out;
      }

      // Walk every calendar day from monthStart → monthEnd accumulating running totals
      const cursor = new Date(monthStart + 'T00:00:00');
      const endDate = new Date(monthEnd + 'T00:00:00');
      while (cursor <= endDate) {
        const dk = cursor.toISOString().split('T')[0];
        if (mtdByDate[dk]) {
          runIncome  += mtdByDate[dk].income;
          runExpense += mtdByDate[dk].expense;
          for (const pmk of Object.keys(mtdByDate[dk].pmInflow)) {
            runPmInflow[pmk]  = (runPmInflow[pmk]  || 0) + mtdByDate[dk].pmInflow[pmk];
          }
          for (const pmk of Object.keys(mtdByDate[dk].pmOutflow)) {
            runPmOutflow[pmk] = (runPmOutflow[pmk] || 0) + mtdByDate[dk].pmOutflow[pmk];
          }
        }
        // Snapshot only for days present in our result set
        if (daysInMonth.includes(dk)) {
          // net per PM = cumulative inflow - cumulative outflow  (same as /treasury/daily)
          const pmSnapshot: Record<string, number> = {};
          const allPmKeys = new Set([...Object.keys(runPmInflow), ...Object.keys(runPmOutflow)]);
          for (const pmk of allPmKeys) {
            pmSnapshot[pmk] = (runPmInflow[pmk] || 0) - (runPmOutflow[pmk] || 0);
          }
          mtdMap[dk] = {
            income:  runIncome,
            expense: runExpense,
            paymentTotals: pmSnapshot,
          };
        }
        cursor.setDate(cursor.getDate() + 1);
      }
    }

    // ── 6c. Build final day rows with MTD attached ─────────────────────────
    const days = sortedDateKeys.map(dateKey => {
        const d = dayMap[dateKey];
        const netTotal = d.totalIncome - d.totalExpense;

        // Resolve day status
        let status: 'open' | 'closed' | 'unknown' = 'unknown';
        if (dayStatusMap[dateKey] !== undefined) {
          status = dayStatusMap[dateKey] === 1 ? 'open' : 'closed';
        }

        // Build per-pm totals (keyed by pm id as string)
        const paymentTotals: Record<string, number> = {};
        for (const pm of paymentMethods) {
          paymentTotals[String(pm.id)] = d.paymentTotals[String(pm.id)] || 0;
        }
        if (d.paymentTotals['null'] !== undefined) {
          paymentTotals['null'] = d.paymentTotals['null'];
        }

        // MTD values
        const mtd = mtdMap[dateKey] ?? { income: 0, expense: 0, paymentTotals: {} };
        const monthToDatePaymentTotals: Record<string, number> = {};
        for (const pm of paymentMethods) {
          monthToDatePaymentTotals[String(pm.id)] = mtd.paymentTotals[String(pm.id)] || 0;
        }
        if (mtd.paymentTotals['null'] !== undefined) {
          monthToDatePaymentTotals['null'] = mtd.paymentTotals['null'];
        }

        return {
          date: dateKey,
          totalIncome: d.totalIncome,
          totalExpense: d.totalExpense,
          netTotal,
          transactionsCount: d.transactionsCount,
          status,
          paymentTotals,
          monthToDateIncome:        mtd.income,
          monthToDateExpense:       mtd.expense,
          monthToDateNetTotal:      mtd.income - mtd.expense,
          monthToDatePaymentTotals,
        };
      });

    // ── 7. Period-level summary ────────────────────────────────────────────
    let totalIncome  = 0;
    let totalExpense = 0;
    let totalTx      = 0;
    const totalByPaymentMethod: Record<string, number> = {};

    for (const pm of paymentMethods) {
      totalByPaymentMethod[String(pm.id)] = 0;
    }

    for (const day of days) {
      totalIncome  += day.totalIncome;
      totalExpense += day.totalExpense;
      totalTx      += day.transactionsCount;

      for (const pmKey of Object.keys(day.paymentTotals)) {
        totalByPaymentMethod[pmKey] = (totalByPaymentMethod[pmKey] || 0) + day.paymentTotals[pmKey];
      }
    }

    // ── 8. Load users for filter dropdown ────────────────────────────────
    const usersResult = await db.request().input('tenantId', sql.UniqueIdentifier, tenantId).query(`
      SELECT u.UserID, u.UserName
      FROM dbo.TblUser u
      WHERE EXISTS (SELECT 1 FROM dbo.TenantMembership m WHERE m.LegacyUserId = u.UserID AND m.TenantId = @tenantId)
      ORDER BY u.UserName ASC
    `);

    return NextResponse.json({
      paymentMethods,
      summary: {
        totalIncome,
        incomeBreakdown,
        totalExpense,
        netTotal: totalIncome - totalExpense,
        totalByPaymentMethod,
        daysCount:        days.length,
        transactionsCount: totalTx,
      },
      days,
      users: usersResult.recordset.map((u: any) => ({
        userId:   u.UserID,
        userName: u.UserName,
      })),
    });

  } catch (error) {
    if (isTenantContextError(error)) return NextResponse.json({ error: error.publicMessage }, { status: error.status });
    console.error('[api/treasury/period-summary] GET error:', error);
    return NextResponse.json(
      {
        error:   'فشل تحميل ملخص الخزنة للفترة',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}
