import { NextRequest, NextResponse } from 'next/server';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';
import { getPool, sql } from '@/lib/db';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import {
  isReportBranchScope,
  parseReportScopeQuery,
  reportScopeMetadata,
  resolveReportBranchScope,
} from '@/lib/branch';

const PAGE = '/reports/deductions/monthly';

// GET /api/deductions/monthly-summary — Get monthly deductions summary per employee
// Phase 1E: branch-scoped. `branchId`/`scope=all` are hidden query params — no
// branch switcher UI is exposed. Default = caller's active branch.
export async function GET(req: NextRequest) {
  try {
    const auth = await requirePageAccess(PAGE);
    if (!isAuthResult(auth)) return auth;

    const db = await getPool();
    const url = new URL(req.url);
    const month = url.searchParams.get('month'); // Format: YYYY-MM
    const employeeId = url.searchParams.get('employeeId');

    const { requestedBranchId, requestedAllBranches } = parseReportScopeQuery(url.searchParams);
    const scope = await resolveReportBranchScope({
      requestedBranchId,
      requestedAllBranches,
      allowAllBranchesIfPermitted: true,
    });
    if (!isReportBranchScope(scope)) return scope;
    const branchIds = scope.mode === 'single' ? [scope.branchId] : scope.branchIds;

    // Default to current month if not specified
    const targetMonth = month || new Date().toISOString().slice(0, 7);

    const branchPlaceholders = branchIds.map((_, i) => `@branchId${i}`).join(',');
    let whereClause = `
      WHERE cm.invType = N'مصروفات' 
        AND cm.inOut = N'out'
        AND ${liveCashMovePredicate('cm')} 
        AND cat.CatName LIKE N'%سلف%'
        AND FORMAT(cm.invDate, 'yyyy-MM') = @targetMonth
        AND cm.BranchID IN (${branchPlaceholders})
    `;
    
    const request = db.request();
    request.input('targetMonth', sql.NVarChar(7), targetMonth);
    request.input('tenantId', sql.UniqueIdentifier, auth.tenantId);
    branchIds.forEach((id, i) => request.input(`branchId${i}`, sql.Int, id));

    if (employeeId) {
      whereClause += ' AND EXISTS (SELECT 1 FROM dbo.TblExpCatEmpMap m WHERE m.ExpINID = cm.ExpINID AND m.EmpID = @employeeId AND m.TxnKind = N\'advance\')';
      request.input('employeeId', sql.Int, parseInt(employeeId));
    }

    const result = await request.query(`
      SELECT 
        emp.EmpID,
        emp.EmpName,
        emp.Job,
        COUNT(cm.ID) AS DeductionCount,
        SUM(cm.GrandTolal) AS TotalDeductions,
        MIN(cm.invDate) AS FirstDeductionDate,
        MAX(cm.invDate) AS LastDeductionDate,
        STRING_AGG(
          CAST(cm.invID AS NVARCHAR) + N' (' + FORMAT(cm.GrandTolal, 'N2') + N' ج.م)', 
          N', '
        ) WITHIN GROUP (ORDER BY cm.invDate DESC) AS DeductionDetails
      FROM [dbo].[TblCashMove] cm
      LEFT JOIN [dbo].[TblExpINCat] cat ON cm.ExpINID = cat.ExpINID
      LEFT JOIN [dbo].[TblExpCatEmpMap] map ON cm.ExpINID = map.ExpINID AND map.TxnKind = N'advance'
      LEFT JOIN [dbo].[TblEmp] emp ON map.EmpID = emp.EmpID AND emp.TenantId = @tenantId
      ${whereClause}
      GROUP BY emp.EmpID, emp.EmpName, emp.Job
      HAVING COUNT(cm.ID) > 0
      ORDER BY emp.EmpName
    `);

    // Get overall summary
    const summaryRequest = db.request();
    summaryRequest.input('targetMonth', sql.NVarChar(7), targetMonth);
    summaryRequest.input('tenantId', sql.UniqueIdentifier, auth.tenantId);
    branchIds.forEach((id, i) => summaryRequest.input(`branchId${i}`, sql.Int, id));
    const summaryResult = await summaryRequest.query(`
        SELECT 
          COUNT(cm.ID) AS TotalDeductionCount,
          SUM(cm.GrandTolal) AS GrandTotalDeductions,
          COUNT(DISTINCT emp.EmpID) AS UniqueEmployeesCount
        FROM [dbo].[TblCashMove] cm
        LEFT JOIN [dbo].[TblExpINCat] cat ON cm.ExpINID = cat.ExpINID
        LEFT JOIN [dbo].[TblExpCatEmpMap] map ON cm.ExpINID = map.ExpINID AND map.TxnKind = N'advance'
        LEFT JOIN [dbo].[TblEmp] emp ON map.EmpID = emp.EmpID AND emp.TenantId = @tenantId
        WHERE cm.invType = N'مصروفات' 
          AND cm.inOut = N'out'
        AND ${liveCashMovePredicate('cm')} 
          AND cat.CatName LIKE N'%سلف%'
          AND FORMAT(cm.invDate, 'yyyy-MM') = @targetMonth
          AND cm.BranchID IN (${branchPlaceholders})
      `);

    // New, verified ledger-only deductions. Do not add them to historical cash
    // amounts, which are retained unchanged for source review.
    const noncashRequest=db.request()
      .input('targetMonth',sql.NVarChar(7),targetMonth)
      .input('tenantId',sql.UniqueIdentifier,auth.tenantId);
    branchIds.forEach((id,i)=>noncashRequest.input(`branchId${i}`,sql.Int,id));
    if(employeeId)noncashRequest.input('employeeId',sql.Int,parseInt(employeeId,10));
    let noncashSummary: { TotalDeductionCount: number; GrandTotalDeductions: number; UniqueEmployeesCount: number } | null=null;
    try {
    const noncashResult=await noncashRequest.query(`
      SELECT COUNT(*) AS TotalDeductionCount,
        ISNULL(SUM(l.Amount),0) AS GrandTotalDeductions,
        COUNT(DISTINCT l.EmpID) AS UniqueEmployeesCount
      FROM dbo.TblEmpLedgerEntry l
      JOIN dbo.TblEmp e ON e.EmpID=l.EmpID
      WHERE l.EntryReason = N'deduction'
        AND l.EntryDirection = N'debit'
        AND l.IsVoided = 0
        AND l.CashMoveID IS NULL
        AND l.RefType LIKE N'NoncashDeduction:%'
        AND l.PayrollMonth = @targetMonth
        AND e.TenantId = @tenantId
        AND l.BranchID IN (${branchPlaceholders})
        AND EXISTS(SELECT 1 FROM dbo.Location loc WHERE loc.LegacyBranchId=l.BranchID AND loc.TenantId=@tenantId)
        ${employeeId ? 'AND l.EmpID = @employeeId' : ''}
    `);
    noncashSummary=noncashResult.recordset[0];
    }catch(error){
      // Older installations without the ledger cannot claim zero noncash deductions.
      const message=error instanceof Error?error.message.toLowerCase():'';
      if(!message.includes('tblempledgerentry')||!message.includes('invalid object name'))throw error;
    }
    const monthName = new Date(targetMonth + '-01').toLocaleDateString('ar-EG-u-nu-latn', { 
      year: 'numeric', 
      month: 'long' 
    });

    return NextResponse.json({
      month: targetMonth,
      monthName,
      employees: result.recordset,
      summary: summaryResult.recordset[0] || {
        TotalDeductionCount: 0,
        GrandTotalDeductions: 0,
        UniqueEmployeesCount: 0
      },
      noncashSummary,
      scope: reportScopeMetadata(scope),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/deductions/monthly-summary] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
