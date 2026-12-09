import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import sql from 'mssql';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { EMPLOYEE_FUNDING_CATEGORY_NAME } from '@/lib/services/employeeLedgerFundingService';
import type { DailyTreasuryData, TreasurySummary, PaymentMethodBreakdown, TreasuryFilters } from '@/lib/types/treasury';
import { isFinancialReportClassificationEnabled } from '@/lib/accounting/financialReportFlags';
import { maybeBuildClassificationPayloadForDateRange } from '@/lib/accounting/financialReportClassificationService';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { treasuryIncomeBreakdownQuery } from '@/lib/treasury/incomeBreakdownSql';
import { buildTreasuryIncomeBreakdown, type TreasuryIncomeGroup, type TreasurySaleLine } from '@/lib/treasury/incomeBreakdown';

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
    const includeIncomeBreakdown = searchParams.get('includeIncomeBreakdown') === '1';
    // The shared cashier view keeps its original response; detailed names require admin-page access.
    let detailTenantId: string | undefined;
    if (includeIncomeBreakdown) {
      const auth = await requirePageAccess('/treasury/daily');
      if (!isAuthResult(auth)) return auth;
      if (auth.activeBranchId !== branch.branchId || auth.tenantId !== branch.tenantId) {
        return NextResponse.json({ error: 'غير مصرح' }, { status: 403 });
      }
      detailTenantId = auth.tenantId;
    }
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
    
    // Same server-generated day/date/shift/user/live-movement predicates for both views.
    // Keep the ordinary (cashier) request unchanged and avoid extra queries for it.
    if (detailTenantId) breakdownRequest.input('tenantId', sql.UniqueIdentifier, detailTenantId);
    const breakdownResult = await breakdownRequest.query(detailTenantId
      ? breakdownQuery + ';\n' + treasuryIncomeBreakdownQuery(whereClause)
      : breakdownQuery);
    const detailSets = breakdownResult.recordsets as unknown as [unknown[], TreasuryIncomeGroup[], TreasurySaleLine[]];
    const incomeBreakdown = detailTenantId ? buildTreasuryIncomeBreakdown(detailSets[1], detailSets[2]) : undefined;
    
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
      
      // Track cash net
      if (row.PaymentMethod && row.PaymentMethod.includes('نقد')) {
        cashNet = net;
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
        incomeInflow: row.IncomeInflow || 0
      };
    });
    
    // Calculate percentages
    paymentMethods.forEach(pm => {
      pm.percentageOfTotal = grandNet !== 0 ? (pm.net / grandNet) * 100 : 0;
    });
    
    const summary: TreasurySummary = {
      totalInflow,
      ...(incomeBreakdown !== undefined ? { incomeBreakdown } : {}),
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
