import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isReportBranchScope, resolveReportBranchScope } from '@/lib/branch';
import { isValidCarryoverReportDate } from '@/lib/hr/employeeMonthCarryoverReport';
import { getEmployeeMonthCarryoverReport } from '@/lib/services/employeeMonthCarryoverReportService';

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
    const report=await getEmployeeMonthCarryoverReport({tenantId:auth.tenantId,branchId:scope.branchId,from,to,direction});
    return NextResponse.json(report,{headers:{'Cache-Control':'private, no-store'}});
  }catch(e){
    console.error('[payroll-carryover report]',e instanceof Error?e.message:'unknown');
    return NextResponse.json({error:'تعذر تحميل ترحيلات المستحقات'},{status:500});
  }
}
