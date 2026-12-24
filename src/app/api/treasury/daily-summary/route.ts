import { listUserValidBranchAccess } from '@/lib/branch/repository';
import { addProductClaimFundingOpening, employeeFundingMonthForScope, projectEmployeeFundingOpening, type FundingOpeningRow, type ProductClaimOpeningRow } from '@/lib/hr/employeeMonthCarryover';
import { employeeFundingOpeningSql, productClaimFundingOpeningSql } from '@/lib/treasury/employeeFundingOpeningSql';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';
import { netTreasuryMovementTotals, scopedInternalTransferTotalsSql } from '@/lib/treasury/dailyPresentedTransfers';
import { NextRequest, NextResponse } from 'next/server';
import { rejectUnexpectedTreasuryBranch } from '@/lib/treasury/expectedBranchResponse';
import { getPool } from '@/lib/db';
import sql from 'mssql';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { EMPLOYEE_FUNDING_CATEGORY_NAME } from '@/lib/services/employeeLedgerFundingService';
import type { DailyTreasuryData, TreasurySummary, PaymentMethodBreakdown, TreasuryFilters } from '@/lib/types/treasury';
import { isFinancialReportClassificationEnabled } from '@/lib/accounting/financialReportFlags';
import { maybeBuildClassificationPayloadForDateRange } from '@/lib/accounting/financialReportClassificationService';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';
import { dailyTreasuryIncomeGroupsSql, dailyTreasuryIncomeSql } from '@/lib/treasury/dailyIncomeSql';
import { PROFESSIONAL_CASH_IN_SCHEMA_SQL, professionalCashInProofSql } from '@/lib/treasury/professionalCashInProofSql';
import { sameProfessionalCashInSnapshot } from '@/lib/treasury/professionalCashInSnapshot';
import { verifiedEmployeeTipSql } from '@/lib/accounting/verifiedEmployeeTipsSql';
import { buildDailyTreasuryIncomeSources, buildUntypedTreasuryInvoiceBreakdown, isTreasuryInvoiceEvidenceRole, type TreasuryIncomeGroup, type TreasurySaleLine } from '@/lib/treasury/incomeBreakdown';

const DAY_MS = 86_400_000;
const MAX_EVIDENCE_DAYS = 62;

function evidenceDate(value: string | null): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : null;
}

function validEvidenceScope(params: URLSearchParams): boolean {
  const day = params.get('newDay');
  const start = params.get('dateFrom');
  const end = params.get('dateTo');
  const shift = params.get('shiftMoveId');
  const cashier = params.get('userId');
  if (day !== null && evidenceDate(day) === null) return false;
  if (start !== null || end !== null) {
    const from = evidenceDate(start);
    const to = evidenceDate(end);
    if (from === null || to === null || to < from || (to - from) / DAY_MS >= MAX_EVIDENCE_DAYS) return false;
  }
  return (day !== null || shift !== null || start !== null)
    && [shift, cashier].every(value => value === null || (/^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647));
}

const OPTIONAL_PROOF_LIMIT_MS = 1200;

async function boundedProofQuery(request: Pick<sql.Request, 'query' | 'cancel'>, statement: string, deadline: number) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('Professional treasury proof deadline exceeded');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request.query(statement),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Professional treasury proof deadline exceeded'));
          try { request.cancel?.(); } catch { /* the ordinary breakdown is independent */ }
        }, remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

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
  const evidenceRequested = request.nextUrl.searchParams.get('includeUntypedInvoiceEvidence') === '1';
  const privateHeaders = { 'Cache-Control': 'private, no-store' };
  
  try {
    // PHASE1D: never trust browser branchId — always filter by the session's active branch
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const searchParams = request.nextUrl.searchParams;
    const newDay = searchParams.get('newDay') || null;
    const dateFrom = searchParams.get('dateFrom');
    const dateTo = searchParams.get('dateTo');
    const shiftMoveId = searchParams.get('shiftMoveId') ? parseInt(searchParams.get('shiftMoveId')!) : null;
    const userId = searchParams.get('userId') ? parseInt(searchParams.get('userId')!) : null;
    
    if (evidenceRequested) {
      const access = await requirePageAccess('/treasury/daily');
      if (!isAuthResult(access)) return access;
      if (!branch.canViewReports || !isTreasuryInvoiceEvidenceRole(access)) {
        return NextResponse.json({ error: 'غير مصرح بعرض تفاصيل تقارير هذا الفرع' }, { status: 403, headers: privateHeaders });
      }
      if (Number(searchParams.get('expectedBranchId')) !== branch.branchId) {
        return NextResponse.json({ error: 'الفرع اتغير. حدّث التقرير الأول.' }, { status: 409, headers: privateHeaders });
      }
      if (!validEvidenceScope(searchParams)) {
        return NextResponse.json({ error: 'اختار يوم عمل أو وردية صالحة، أو فترة لا تزيد عن ٦٢ يوم.' }, { status: 400, headers: privateHeaders });
      }
    }

    const branchMismatch = rejectUnexpectedTreasuryBranch(request.nextUrl.searchParams, branch.branchId);
    if (branchMismatch) return branchMismatch;

    // getPool initializes the treasury reversal-column capability before constructing predicates.
    db = await getPool();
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
      
      // Track cash net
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
    
    let incomeSources: DailyTreasuryData['incomeSources'];
    let professionalIncomeSources: DailyTreasuryData['professionalIncomeSources'];
    if (evidenceRequested || (searchParams.get('includeIncomeSources') === '1' && (params.newDay || params.dateFrom || params.dateTo || params.shiftMoveId))) {
      try {
        const tenantId = await tenantIdForBranchContext(branch, db);
        const connection = db;
        const branchId = branch.branchId;
        const incomeRequest = () => {
          const req = connection.request().input('branchId', sql.Int, branchId).input('tenantId', sql.UniqueIdentifier, tenantId);
          for (const [key, value] of Object.entries(params)) {
            req.input(key, key === 'shiftMoveId' || key === 'userId' ? sql.Int : sql.Date, value);
          }
          return req;
        };
        const ordinary = await incomeRequest().query(dailyTreasuryIncomeSql(whereClause, evidenceRequested));
        const [rows, lines] = ordinary.recordsets as unknown as [TreasuryIncomeGroup[], TreasurySaleLine[]];
        if (evidenceRequested) {
          const evidence = buildUntypedTreasuryInvoiceBreakdown(rows, lines, totalInflow, branch.branchId);
          if (!evidence) {
            return NextResponse.json({ error: 'تعذر مطابقة تفاصيل الفواتير. جرّب فترة أقصر أو حدّث التقرير.' }, { status: 409, headers: privateHeaders });
          }
          return NextResponse.json(evidence, { headers: privateHeaders });
        }
        incomeSources = buildDailyTreasuryIncomeSources(rows, lines, totalInflow);
        if (incomeSources && searchParams.get('includeProfessionalIncomeGroups') === '1'
          && branch.canViewReports && String(branchId) === searchParams.get('expectedBranchId')
          && validEvidenceScope(searchParams)) {
          try {
            const access = await requirePageAccess('/treasury/daily');
            if (isAuthResult(access) && isTreasuryInvoiceEvidenceRole(access)) {
              const deadline = Date.now() + OPTIONAL_PROOF_LIMIT_MS;
              const probe = await boundedProofQuery(connection.request(), PROFESSIONAL_CASH_IN_SCHEMA_SQL, deadline);
              const { hasLedger, hasSettlement } = probe.recordset[0] ?? {};
              if (Number(hasLedger) === 1 && Number(hasSettlement) === 1) {
                const proof = professionalCashInProofSql({
                  hasLedger: true, hasSettlement: true,
                  verifiedTipSql: verifiedEmployeeTipSql('cm', 'cat'),
                });
                const enhanced = await boundedProofQuery(incomeRequest(), dailyTreasuryIncomeGroupsSql(whereClause, proof), deadline);
                const groupedRows = Array.isArray(enhanced.recordsets)
                  ? enhanced.recordsets[0] as TreasuryIncomeGroup[] | undefined : undefined;
                if (groupedRows && sameProfessionalCashInSnapshot(rows, groupedRows)) {
                  professionalIncomeSources = buildDailyTreasuryIncomeSources(groupedRows, lines, totalInflow, undefined, true) ?? undefined;
                }
              }
            }
          } catch {
            // Unsupported, slow or failing proof must not delay or disable the original closing detail.
          }
        }
      } catch {
        // A failed analytical read must not prevent reconciliation or changing shifts.
        if (evidenceRequested) {
          return NextResponse.json({ error: 'تعذر تحميل تفاصيل الفواتير' }, { status: 500, headers: privateHeaders });
        }
        incomeSources = null;
      }
    }

    // Only the daily presentation uses this pair offset. Keep raw cash, the
    // existing accounting payload, evidence reconciliation and close unchanged.
    let movementTotals: DailyTreasuryData['movementTotals'];
    if (searchParams.get('includeMovementTotals') === '1' && liveCashMovePredicate('cm') !== '1=1') {
      try {
        const request = db.request().input('branchId', sql.Int, branch.branchId);
        for (const [key, value] of Object.entries(params)) {
          request.input(key, key === 'shiftMoveId' || key === 'userId' ? sql.Int : sql.Date, value);
        }
        const pairs = await request.query(scopedInternalTransferTotalsSql(whereClause));
        movementTotals = netTreasuryMovementTotals(summary, pairs.recordset[0]);
      } catch { /* Missing proof/capability: retain raw movement figures and labels. */ }
    }

    // Opening employee funding is not a cash receipt; expose only as an
    // optional authorized month-start projection. Raw summary remains intact.
    let monthlyEmployeeFundingOpening: DailyTreasuryData['monthlyEmployeeFundingOpening'];
    const openingMonth = searchParams.get('includeEmployeeFundingOpening') === '1'
      ? employeeFundingMonthForScope(searchParams) : null;
    if (openingMonth && branch.canViewReports && searchParams.get('expectedBranchId') === String(branch.branchId)) {
      try {
        const access = await requirePageAccess('/treasury/daily');
        const hr = await requirePageAccess('/admin/hr');
        if (isAuthResult(access) && isAuthResult(hr) && isTreasuryInvoiceEvidenceRole(access) &&
            access.userId === hr.userId && access.tenantId.toLowerCase() === hr.tenantId.toLowerCase() &&
            access.activeBranchId === branch.branchId && hr.activeBranchId === branch.branchId &&
            (await listUserValidBranchAccess(access.userId)).some(g => g.branchId === branch.branchId && g.canViewReports)) {
          const tenantId = await tenantIdForBranchContext(branch, db);
          if (tenantId.toLowerCase() !== access.tenantId.toLowerCase()) throw new Error('Opening funding tenant mismatch');
          monthlyEmployeeFundingOpening = null;
          const cmd = db.request().input('tenantId', sql.UniqueIdentifier, tenantId)
            .input('branchId', sql.Int, branch.branchId).input('month', sql.NVarChar(7), openingMonth);
          const evidence = await boundedProofQuery(cmd, employeeFundingOpeningSql, Date.now() + OPTIONAL_PROOF_LIMIT_MS);
          const rows: FundingOpeningRow[] = evidence.recordset.map(row => ({
            id: Number(row.id), empId: Number(row.empId), branchId: Number(row.branchId),
            refType: row.refType, payrollMonth: row.payrollMonth, entryDate: row.entryDate,
            entryDirection: row.entryDirection, entryReason: row.entryReason,
            amount: typeof row.amount === 'number' ? row.amount : NaN,
            cashMoveId: row.cashMoveId === null ? null : Number(row.cashMoveId),
            // Treat null or any unknown status as unverified.
            isVoided: row.isVoided !== false && row.isVoided !== 0,
          }));
          monthlyEmployeeFundingOpening = projectEmployeeFundingOpening({
            month: openingMonth, branchId: branch.branchId, rows,
            actualInflow: summary.totalInflow, actualOutflow: summary.totalOutflow,
          });
          try{
            const productCmd=db.request().input('tenantId',sql.UniqueIdentifier,tenantId).input('branchId',sql.Int,branch.branchId).input('month',sql.NVarChar(7),openingMonth);
            const typed=await boundedProofQuery(productCmd,productClaimFundingOpeningSql,Date.now()+OPTIONAL_PROOF_LIMIT_MS);
            const resultSets=typed.recordsets as unknown as [ProductClaimOpeningRow[],{present:number;typedCount:number}[]];
            monthlyEmployeeFundingOpening=addProductClaimFundingOpening(monthlyEmployeeFundingOpening,{tenantId,branchId:branch.branchId,month:openingMonth,rows:resultSets[0]??[],typedCount:Number(resultSets[1]?.[0]?.typedCount),present:resultSets[1]?.[0]?.present===1});
          }catch{monthlyEmployeeFundingOpening={...monthlyEmployeeFundingOpening,openingProductTargetFunding:0,productOpeningStatus:'review'};}
        }
      } catch { /* no change to ordinary treasury on missing or failed optional evidence */ }
    }

    const response: DailyTreasuryData = {
      summary,
      ...(movementTotals ? { movementTotals } : {}),
      ...(monthlyEmployeeFundingOpening !== undefined ? { monthlyEmployeeFundingOpening } : {}),
      paymentMethods,
      filters: filterInfo,
      incomeSources,
      professionalIncomeSources,
    };

    const responseOptions = (professionalIncomeSources || monthlyEmployeeFundingOpening !== undefined) ? { headers: privateHeaders } : undefined;
    if (!isFinancialReportClassificationEnabled()) {
      return NextResponse.json(response, responseOptions);
    }

    const treasuryStart = dateFrom ?? filterInfo.dayDate ?? dateTo;
    const treasuryEnd = dateTo ?? filterInfo.dayDate ?? dateFrom;

    if (!treasuryStart || !treasuryEnd) {
      return NextResponse.json(response, responseOptions);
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
    }, responseOptions);
    
  } catch (error) {
    console.error('[api/treasury/daily-summary] GET error:', error);
    if (evidenceRequested) {
      return NextResponse.json({ error: 'تعذر تحميل تفاصيل الفواتير' }, { status: 500, headers: privateHeaders });
    }
    return NextResponse.json(
      { 
        error: 'فشل تحميل ملخص الخزنة اليومي',
        details: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    );
  }
}
