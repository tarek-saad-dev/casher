import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireBranchOperationAccess, branchAdminTenantScopeResponse } from '@/lib/branch/context';
import { listUserValidBranchAccess, listActiveBranches } from '@/lib/branch/repository';
import { getPool, sql } from '@/lib/db';
import { getEmployeeMonthlyBranchBalance, validateLedgerMonth } from '@/lib/services/employeeLedgerService';
import { planEmployeeMonthCarryover } from '@/lib/hr/employeeMonthCarryover';
import { getCairoCalendarDate } from '@/lib/businessDate';

/** Read-only preview. Financial execution is intentionally not exposed until
 * inter-period cash/clearing policy and locked-period behavior are verified. */
export async function GET(request: NextRequest) {
  const auth=await requireAdmin();
  if(!isAuthResult(auth)) return auth;
  const page=await requirePageAccess('/admin/hr');
  if(!isAuthResult(page)) return page;
  const branch=await requireBranchOperationAccess();
  if(!isActiveBranchContext(branch)) return branch;
  if(branch.userId!==auth.userId || branch.tenantId!==auth.tenantId || page.tenantId!==auth.tenantId) {
    return NextResponse.json({error:'غير مصرح'}, {status:403});
  }
  const q=request.nextUrl.searchParams;
  const empId=Number(q.get('empId')),branchId=Number(q.get('branchId'));
  const sourceMonth=q.get('sourceMonth')??'',destinationMonth=q.get('destinationMonth')??'';
  if(!Number.isSafeInteger(empId)||empId<=0||!Number.isSafeInteger(branchId)||branchId<=0||
     validateLedgerMonth(sourceMonth)||validateLedgerMonth(destinationMonth)||destinationMonth<=sourceMonth||
     sourceMonth>getCairoCalendarDate().slice(0,7)) {
    return NextResponse.json({error:'راجع الموظف والفرع والشهور المحددة'}, {status:400});
  }
  const tenantError=await branchAdminTenantScopeResponse({tenantId:auth.tenantId},branchId);
  if(tenantError) return tenantError;
  try {
    const [allowed,active]=await Promise.all([listUserValidBranchAccess(auth.userId),listActiveBranches()]);
    if(!active.some(b=>b.branchId===branchId)||
       !(branch.branchId===branchId||allowed.some(a=>a.branchId===branchId&&a.canOperate))) {
      return NextResponse.json({error:'غير مصرح بالتشغيل على هذا الفرع'}, {status:403});
    }
    const db=await getPool();
    const employee=await db.request().input('emp',sql.Int,empId).input('tenant',sql.UniqueIdentifier,auth.tenantId)
      .query('SELECT EmpID,EmpName FROM dbo.TblEmp WHERE EmpID=@emp AND TenantId=@tenant');
    if(!employee.recordset[0]) return NextResponse.json({error:'الموظف غير موجود'}, {status:404});
    const [sourceBalance,destinationBalance]=await Promise.all([
      getEmployeeMonthlyBranchBalance(empId,branchId,sourceMonth),
      getEmployeeMonthlyBranchBalance(empId,branchId,destinationMonth),
    ]);
    const raw=q.get('amount');
    const amount=raw===null?Math.max(0,sourceBalance):Number(raw);
    const projection=amount>0&&sourceBalance>0
      ? planEmployeeMonthCarryover({sourceMonth,destinationMonth,sourceBalance,destinationBalance,amount})
      : null;
    return NextResponse.json({empId,empName:employee.recordset[0].EmpName,branchId,
      sourceMonth,destinationMonth,sourceBalance,destinationBalance,projection,executionEnabled:false},
      {headers:{'Cache-Control':'private, no-store'}});
  } catch(error) {
    console.error('[employee-month-carryover preview]',error instanceof Error?error.message:'unknown');
    return NextResponse.json({error:'تعذر معاينة الترحيل — راجع الرصيد والشهور المحددة'}, {status:400});
  }
}
