import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import sql from 'mssql';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { EMPLOYEE_FUNDING_CATEGORY_NAME } from '@/lib/services/employeeLedgerFundingService';
import type { DailyTreasuryData, TreasurySummary, PaymentMethodBreakdown, TreasuryFilters } from '@/lib/types/treasury';
import { isFinancialReportClassificationEnabled } from '@/lib/accounting/financialReportFlags';
import { maybeBuildClassificationPayloadForDateRange } from '@/lib/accounting/financialReportClassificationService';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';
import { buildTreasuryIncomeBreakdown } from '@/lib/treasury/incomeBreakdown';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';

/**
 * GET /api/treasury/daily-summary
 * Get daily treasury summary with payment method breakdown
 * 
 * Query params:
 * - newDay: business day number
 * - dateFrom: start date (YYYY-MM-DD)
 * - dateTo: end date (YYYY-MM-DD)
 * - shiftMoveId: specific shift
 * - userId: filter by user
 */
export async function GET(request: NextRequest) {
  let db;
  
  try {
    // PHASE1D: never trust browser branchId — always filter by the session's active branch
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    db = await getPool();
    
    const searchParams = request.nextUrl.searchParams;
    const newDay = searchParams.get('newDay') || null;
    const dateFrom = searchParams.get('dateFrom');
    const dateTo = searchParams.get('dateTo');
    const shiftMoveId = searchParams.get('shiftMoveId') ? parseInt(searchParams.get('shiftMoveId')!) : null;
    const userId = searchParams.get('userId') ? parseInt(searchParams.get('userId')!) : null;
    
    // Build WHERE clause dynamically
    const whereConditions: string[] = ['cm.BranchID = @branchId'];
    const params: Record<string, string | number> = {};

    appendTreasuryCashMoveFilters(whereConditions, params, {
      newDay,
      dateFrom,
      dateTo,
      shiftMoveId,
      userId,
    });
    
    const whereClause = whereConditions.join(' AND ');
    
    // Get payment method breakdown
    // Group by cm.PaymentMethodID (not pm.PaymentID) so that rows where PaymentMethodID IS NULL
    // form their own group, and COALESCE normalises NULL/empty PaymentMethod names.
    const breakdownQuery = `
      SELECT
        cm.PaymentMethodID AS PaymentID,
        COALESCE(NULLIF(LTRIM(RTRIM(pm.PaymentMethod)), N''), N'\u0637\u0631\u064a\u0642\u0629 \u062f\u0641\u0639 \u063a\u064a\u0631 \u0645\u062d\u062f\u062f\u0629') AS PaymentMethod,
        SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END) AS Inflow,
        SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END) AS Outflow,
        SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END) -
        SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END) AS Net,
        COUNT(cm.ID) AS TransactionCount,
        SUM(CASE WHEN cm.inOut = N'in' THEN 1 ELSE 0 END) AS InflowCount,
        SUM(CASE WHEN cm.inOut = N'in' AND cm.invType = N'مبيعات' THEN cm.GrandTolal ELSE 0 END) AS SalesInflow,
        SUM(CASE
          WHEN cm.inOut = N'in'
           AND cm.invType = N'ايرادات'
           AND ISNULL(cat.CatName, N'') <> @employeeFundingCategory
          THEN cm.GrandTolal ELSE 0 END) AS IncomeInflow
      FROM [dbo].[TblCashMove] cm
      LEFT JOIN [dbo].[TblExpINCat] cat ON cat.ExpINID = cm.ExpINID
      LEFT JOIN [dbo].[TblPaymentMethods] pm ON cm.PaymentMethodID = pm.PaymentID
      LEFT JOIN [dbo].[TblShiftMove] sm ON cm.ShiftMoveID = sm.ID
      WHERE ${whereClause}
      GROUP BY cm.PaymentMethodID,
               COALESCE(NULLIF(LTRIM(RTRIM(pm.PaymentMethod)), N''), N'\u0637\u0631\u064a\u0642\u0629 \u062f\u0641\u0639 \u063a\u064a\u0631 \u0645\u062d\u062f\u062f\u0629')
      ORDER BY Net DESC
    `;
    
    const breakdownRequest = db.request();
    breakdownRequest.input('employeeFundingCategory', sql.NVarChar(200), EMPLOYEE_FUNDING_CATEGORY_NAME);
    breakdownRequest.input('branchId', sql.Int, branch.branchId);
    Object.keys(params).forEach(key => {
      if (key === 'shiftMoveId' || key === 'userId') {
        breakdownRequest.input(key, sql.Int, params[key]);
      } else {
        breakdownRequest.input(key, sql.Date, params[key]);
      }
    });
    
    const breakdownResult = await breakdownRequest.query(breakdownQuery);
    
    // Calculate totals
    let totalInflow = 0;
    let totalOutflow = 0;
    let grandNet = 0;
    let cashNet = 0;
    let transactionCount = 0;
    let topPaymentMethod: string | null = null;
    let maxNet = -Infinity;
    
    const paymentMethods: PaymentMethodBreakdown[] = breakdownResult.recordset.map((row: any) => {
      const inflow = row.Inflow || 0;
      const outflow = row.Outflow || 0;
      const net = row.Net || 0;
      const count = row.TransactionCount || 0;
      
      totalInflow += inflow;
      totalOutflow += outflow;
      grandNet += net;
      transactionCount += count;
      
      // Track cash net — cash method is named «كاش» in production, not «نقدي»,
      // so match all cash spellings and accumulate (was: includes('نقد') only,
      // leaving cashNet = 0 while inflow-outflow was non-zero).
      if (row.PaymentMethod && /نقد|كاش|cash/i.test(row.PaymentMethod)) {
        cashNet += net;
      }
      
      // Track top payment method
      if (net > maxNet) {
        maxNet = net;
        topPaymentMethod = row.PaymentMethod;
      }
      
      const pmId: number | null = row.PaymentID ?? null;
      const pmKey = pmId == null ? 'unassigned' : String(pmId);
      return {
        paymentMethodId: pmId,
        paymentMethodKey: pmKey,
        paymentMethodName: row.PaymentMethod ?? 'طريقة دفع غير محددة',
        inflow,
        outflow,
        net,
        transactionCount: count,
        percentageOfTotal: 0, // Will calculate after
        salesInflow: row.SalesInflow || 0,
        incomeInflow: row.IncomeInflow || 0,
        inflowCount: row.InflowCount || 0
      };
    });
    
    // Calculate percentages
    paymentMethods.forEach(pm => {
      pm.percentageOfTotal = grandNet !== 0 ? (pm.net / grandNet) * 100 : 0;
    });
    
    // تفصيل إجمالي الوارد — exact original computation (same as period-summary):
    // sales receipts allocated to invoice lines (services/products/untyped),
    // every other inflow keeps its real category name.
    const tenantId = await tenantIdForBranchContext(branch, db);
    const inflowRequest = db.request();
    inflowRequest.input('branchId', sql.Int, branch.branchId);
    inflowRequest.input('tenantId', sql.UniqueIdentifier, tenantId);
    Object.keys(params).forEach(key => {
      if (key === 'shiftMoveId' || key === 'userId') inflowRequest.input(key, sql.Int, params[key]);
      else inflowRequest.input(key, sql.Date, params[key]);
    });
    const inflowResult = await inflowRequest.query(`
      SELECT
        SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END) AS Inflow,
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
      GROUP BY cm.invType,
        CASE WHEN cm.inOut = N'in' AND (cm.invType IN (N'مبيعات', N'مبيعات بالكارت') OR cat.ExpINID IS NULL) THEN cm.invID END,
        cm.ExpINID, cat.CatName, cm.IsEmployeePayrollIncome, employeeMap.TxnKind, employee.EmpID, employee.EmpName,
        CASE WHEN cm.inOut = N'in' AND NULLIF(LTRIM(RTRIM(cat.CatName)), N'') IS NULL
          AND (cm.invType NOT IN (N'مبيعات', N'مبيعات بالكارت') OR cm.invType IS NULL OR cm.invID IS NULL) THEN cm.ID END;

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
    `);
    const inflowSets = inflowResult.recordsets as unknown as [
      import('@/lib/treasury/incomeBreakdown').TreasuryIncomeGroup[],
      import('@/lib/treasury/incomeBreakdown').TreasurySaleLine[],
    ];
    const incomeBreakdown = buildTreasuryIncomeBreakdown(inflowSets[0], inflowSets[1]);

    const summary: TreasurySummary = {
      totalInflow,
      totalOutflow,
      grandNet,
      cashNet,
      transactionCount,
      topPaymentMethod
    };
    
    // Get filter context info
    let filterInfo: TreasuryFilters = {
      newDay,
      dayDate: null,
      dateFrom,
      dateTo,
      shiftMoveId,
      shiftName: null,
      userId,
      userName: null
    };
    
    if (newDay !== null) {
      const dayInfoResult = await db.request()
        .input('newDay', sql.Date, newDay)
        .input('branchId', sql.Int, branch.branchId)
        .query(`
          SELECT NewDay AS DayDate FROM [dbo].[TblNewDay] WHERE NewDay = @newDay AND BranchID = @branchId
        `);
      
      if (dayInfoResult.recordset.length > 0) {
        const dayDate = dayInfoResult.recordset[0].DayDate;
        if (dayDate) {
          const date = new Date(dayDate);
          filterInfo.dayDate = isNaN(date.getTime()) ? dayDate : date.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
        }
      }
    }
    
    if (shiftMoveId !== null) {
      const shiftInfoResult = await db.request()
        .input('shiftMoveId', sql.Int, shiftMoveId)
        .input('branchId', sql.Int, branch.branchId)
        .query(`
          SELECT s.ShiftName
          FROM [dbo].[TblShiftMove] sm
          LEFT JOIN [dbo].[TblShift] s ON sm.ShiftID = s.ShiftID
          WHERE sm.ID = @shiftMoveId AND sm.BranchID = @branchId
        `);
      
      if (shiftInfoResult.recordset.length > 0) {
        filterInfo.shiftName = shiftInfoResult.recordset[0].ShiftName;
      }
    }
    
    if (userId !== null) {
      const userInfoResult = await db.request()
        .input('userId', sql.Int, userId)
        .query(`
          SELECT UserName FROM [dbo].[TblUser] WHERE UserID = @userId
        `);
      
      if (userInfoResult.recordset.length > 0) {
        filterInfo.userName = userInfoResult.recordset[0].UserName;
      }
    }
    
    const response: DailyTreasuryData = {
      summary,
      paymentMethods,
      incomeBreakdown,
      filters: filterInfo
    };

    if (!isFinancialReportClassificationEnabled()) {
      return NextResponse.json(response);
    }

    const treasuryStart = dateFrom ?? filterInfo.dayDate ?? dateTo;
    const treasuryEnd = dateTo ?? filterInfo.dayDate ?? dateFrom;

    if (!treasuryStart || !treasuryEnd) {
      return NextResponse.json(response);
    }

    const classification = await maybeBuildClassificationPayloadForDateRange({
      startDate: treasuryStart,
      endDate: treasuryEnd,
      branchId: branch.branchId,
      legacyTotals: {
        totalInflow,
        totalOutflow,
        grandNet,
      },
    });

    return NextResponse.json({
      ...response,
      ...classification,
    });
    
  } catch (error) {
    console.error('[api/treasury/daily-summary] GET error:', error);
    return NextResponse.json(
      { 
        error: 'فشل تحميل ملخص الخزنة اليومي',
        details: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    );
  }
}
