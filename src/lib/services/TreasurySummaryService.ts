/**
 * TreasurySummaryService - Shared service for financial calculations
 * 
 * This service provides a single source of truth for financial summary calculations
 * used across the application (Treasury Daily, Monthly Reports, etc.)
 * 
 * Data Source: TblCashMove (the authoritative source for all financial movements)
 * 
 * Calculation Logic:
 * - totalIncoming (الوارد): Sum of GrandTolal where inOut = 'in'
 * - totalOutgoing (الصادر): Sum of GrandTolal where inOut = 'out'
 * - netAmount (الصافي): totalIncoming - totalOutgoing
 */

import { companyCashMovePredicate } from '@/lib/reports/companyInvoiceScope';
import { getPool } from '@/lib/db';
import sql from 'mssql';
import { EMPLOYEE_FUNDING_CATEGORY_NAME } from '@/lib/services/employeeLedgerFundingService';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';

export interface FinancialSummaryParams {
  companyReport?: boolean;
  fromDate: string; // YYYY-MM-DD
  toDate: string;   // YYYY-MM-DD
  /**
   * Phase 1E: branch-scoped filter. Optional for backward compatibility with
   * existing tests/callers that pre-date branch ownership; production report
   * paths must always pass it.
   */
  branchId?: number;
  shiftMoveId?: number;
  userId?: number;
  newDay?: string;
}

export interface FinancialSummary {
  totalIncoming: number;      // الوارد = كل ما دخل للخزنة
  totalOutgoing: number;      // الصادر = كل ما خرج من الخزنة
  netAmount: number;          // الصافي = الوارد - الصادر
  transactionsCount: number;  // عدد الحركات
  salesIncoming: number;      // الوارد من المبيعات فقط
  incomeIncoming: number;     // الوارد من الإيرادات الأخرى
}

export interface DailyFinancialData {
  day: string; // YYYY-MM-DD
  incoming: number;
  outgoing: number;
  net: number;
}

/**
 * Get financial summary for a date range
 * This is the SINGLE SOURCE OF TRUTH for financial calculations
 */
export async function getFinancialSummary(params: FinancialSummaryParams): Promise<FinancialSummary> {
  const db = await getPool();
  
  const { fromDate, toDate, branchId, shiftMoveId, userId, newDay } = params;
  
  // Build WHERE clause dynamically
  const whereConditions: string[] = ['1=1'];
  const queryParams: Record<string, string | number> = {};

  if (branchId !== undefined) {
    whereConditions.push('cm.BranchID = @branchId');
    queryParams.branchId = branchId;
  }

  appendTreasuryCashMoveFilters(whereConditions, queryParams, {
    newDay,
    // Date range is applied below as the primary filter (always required here)
    shiftMoveId,
    userId,
  }, { branchScoped: branchId !== undefined });
  
  // Date range filter (primary filter)
  whereConditions.push('cm.invDate >= @dateFrom AND cm.invDate <= @dateTo');
  queryParams.dateFrom = fromDate;
  queryParams.dateTo = toDate;
  
  if (params.companyReport) whereConditions.push(companyCashMovePredicate());
  const whereClause = whereConditions.join(' AND ');
  
  // Main summary query - THE SOURCE OF TRUTH
  const summaryQuery = `
    SELECT 
      -- Total Incoming (الوارد الكلي)
      ISNULL(SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END), 0) AS TotalIncoming,
      
      -- Total Outgoing (الصادر الكلي)
      ISNULL(SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END), 0) AS TotalOutgoing,
      
      -- Sales Incoming only (المبيعات)
      ISNULL(SUM(CASE WHEN cm.inOut = N'in' AND cm.invType = N'مبيعات' THEN cm.GrandTolal ELSE 0 END), 0) AS SalesIncoming,
      
      -- Other Income Incoming (الإيرادات الأخرى) — excludes employee funding liability
      ISNULL(SUM(CASE
        WHEN cm.inOut = N'in'
         AND cm.invType = N'ايرادات'
         AND ISNULL(cat.CatName, N'') <> @employeeFundingCategory
        THEN cm.GrandTolal ELSE 0 END), 0) AS IncomeIncoming,
      
      -- Transaction Count
      COUNT(*) AS TransactionsCount
    FROM [dbo].[TblCashMove] cm
    LEFT JOIN [dbo].[TblExpINCat] cat ON cat.ExpINID = cm.ExpINID
    LEFT JOIN [dbo].[TblShiftMove] sm ON cm.ShiftMoveID = sm.ID
    WHERE ${whereClause}
  `;
  
  const request = db.request();
  request.input('employeeFundingCategory', sql.NVarChar(200), EMPLOYEE_FUNDING_CATEGORY_NAME);
  Object.keys(queryParams).forEach(key => {
    if (key === 'shiftMoveId' || key === 'userId' || key === 'branchId') {
      request.input(key, sql.Int, queryParams[key]);
    } else {
      request.input(key, sql.Date, queryParams[key]);
    }
  });
  
  const result = await request.query(summaryQuery);
  const row = result.recordset[0];
  
  const totalIncoming = row.TotalIncoming || 0;
  const totalOutgoing = row.TotalOutgoing || 0;
  
  return {
    totalIncoming,
    totalOutgoing,
    netAmount: totalIncoming - totalOutgoing,
    transactionsCount: row.TransactionsCount || 0,
    salesIncoming: row.SalesIncoming || 0,
    incomeIncoming: row.IncomeIncoming || 0,
  };
}

/**
 * Get daily financial breakdown for a date range
 * Used for charts and daily analysis
 */
export async function getDailyFinancialData(
  fromDate: string,
  toDate: string,
  branchId?: number,
  companyReport = false,
): Promise<DailyFinancialData[]> {
  const db = await getPool();
  
  const query = `
    SELECT 
      CAST(cm.invDate AS DATE) AS Day,
      ISNULL(SUM(CASE WHEN cm.inOut = N'in' THEN cm.GrandTolal ELSE 0 END), 0) AS Incoming,
      ISNULL(SUM(CASE WHEN cm.inOut = N'out' THEN cm.GrandTolal ELSE 0 END), 0) AS Outgoing
    FROM [dbo].[TblCashMove] cm
    WHERE cm.invDate >= @dateFrom AND cm.invDate <= @dateTo
      ${branchId !== undefined ? 'AND cm.BranchID = @branchId' : ''}
      ${companyReport ? 'AND ' + companyCashMovePredicate() : ''}
    GROUP BY CAST(cm.invDate AS DATE)
    ORDER BY Day ASC
  `;
  
  const request = db.request()
    .input('dateFrom', sql.Date, fromDate)
    .input('dateTo', sql.Date, toDate);
  if (branchId !== undefined) {
    request.input('branchId', sql.Int, branchId);
  }
  const result = await request.query(query);
  
  return result.recordset.map((row: any) => ({
    day: new Date(row.Day).toISOString().split('T')[0],
    incoming: row.Incoming || 0,
    outgoing: row.Outgoing || 0,
    net: (row.Incoming || 0) - (row.Outgoing || 0),
  }));
}

/**
 * Get monthly financial summary
 * Convenience method for monthly reports
 */
export async function getMonthlyFinancialSummary(
  year: number,
  month: number,
  branchId?: number,
): Promise<FinancialSummary & { dailyData: DailyFinancialData[] }> {
  // Calculate date range for the month
  const daysInMonth = new Date(year, month, 0).getDate();
  const fromDate = `${year}-${String(month).padStart(2, '0')}-01`;
  const toDate = `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;
  
  // Get summary
  const summary = await getFinancialSummary({ fromDate, toDate, branchId, companyReport: true });
  
  // Get daily breakdown
  const dailyData = await getDailyFinancialData(fromDate, toDate, branchId, true);
  
  // Fill in missing days with zeros
  const completeDailyData: DailyFinancialData[] = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const existingData = dailyData.find(d => d.day === dateStr);
    
    if (existingData) {
      completeDailyData.push(existingData);
    } else {
      completeDailyData.push({
        day: dateStr,
        incoming: 0,
        outgoing: 0,
        net: 0,
      });
    }
  }
  
  return {
    ...summary,
    dailyData: completeDailyData,
  };
}
