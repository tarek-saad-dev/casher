import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isReportBranchScope, resolveReportBranchScope } from '@/lib/branch';
import { MONTH_CARRYOVER_REF_PREFIX } from '@/lib/hr/employeeMonthCarryover';
import { buildCarryoverReport, isValidCarryoverReportDate, type CarryoverReportRow } from '@/lib/hr/employeeMonthCarryoverReport';

export const dynamic='force-dynamic';

/** Read-only view over the original settlement ledger. Never emits cash rows. */
export async function GET(req:NextRequest) {
  try {
    const q=req.nextUrl.searchParams;
    const direction=q.get('direction'),from=q.get('from')??'',to=q.get('to')??'';
    if((direction!=='credit'&&direction!=='debit')||!isValidCarryoverReportDate(from)||
       !isValidCarryoverReportDate(to)||from>to) {
      return NextResponse.json({error:'فترة التقرير غير صالحة'},{status:400});
    }
    const auth=await requirePageAccess(direction==='credit'?'/income-review/all-revenue':'/reports/expenses/monthly');
    if(!isAuthResult(auth))return auth;
    // Employee balances are sensitive even when the cash report itself is available.
    const hr=await requirePageAccess('/admin/hr');
    if(!isAuthResult(hr))return hr;
    if(hr.tenantId!==auth.tenantId||hr.userId!==auth.userId)
      return NextResponse.json({error:'غير مصرح'},{status:403});
    const scope=await resolveReportBranchScope({allowAllBranchesIfPermitted:false});
    if(!isReportBranchScope(scope))return scope;
    if(scope.mode!=='single')return NextResponse.json({error:'اختر فرعاً'},{status:400});
    const db=await getPool();
    const result=await db.request()
      .input('tenant',sql.UniqueIdentifier,auth.tenantId)
      .input('branch',sql.Int,scope.branchId)
      .input('from',sql.Date,from).input('to',sql.Date,to)
      .input('direction',sql.NVarChar(10),direction)
      .input('prefix',sql.NVarChar(80),MONTH_CARRYOVER_REF_PREFIX+'%')
      .query(`
        SELECT l.ID,e.EmpName,b.BranchName,CONVERT(varchar(10),l.EntryDate,23) AS EntryDate,
          l.Amount,l.EntryDirection,l.RefType
        FROM dbo.TblEmpLedgerEntry l
        INNER JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
        INNER JOIN dbo.TblBranch b ON b.BranchID=l.BranchID
        WHERE l.BranchID=@branch AND l.IsVoided=0 AND l.CashMoveID IS NULL
          AND l.EntryReason=N'settlement' AND l.RefType LIKE @prefix
          AND l.EntryDirection=@direction AND l.EntryDate BETWEEN @from AND @to
          AND EXISTS(SELECT 1 FROM dbo.Location loc WHERE loc.TenantId=@tenant AND loc.LegacyBranchId=l.BranchID)
        ORDER BY l.EntryDate DESC,l.ID DESC
      `);
    const rows:CarryoverReportRow[]=result.recordset.map(r=>({
      id:Number(r.ID),employeeName:String(r.EmpName),branchName:String(r.BranchName),
      date:String(r.EntryDate),amount:Number(r.Amount),direction:r.EntryDirection,
      reference:String(r.RefType),reversedEntry:String(r.RefType).endsWith(':reverse'),
    }));
    return NextResponse.json(buildCarryoverReport(from,to,direction,rows),{headers:{'Cache-Control':'private, no-store'}});
  }catch(e){
    console.error('[payroll-carryover report]',e instanceof Error?e.message:'unknown');
    return NextResponse.json({error:'تعذر تحميل ترحيلات المستحقات'},{status:500});
  }
}
