import { withUnitOfWork } from '@/platform/public';
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireBranchOperationAccess, branchAdminTenantScopeResponse } from '@/lib/branch/context';
import { listUserValidBranchAccess, listActiveBranches } from '@/lib/branch/repository';
import { getPool, sql } from '@/lib/db';
import { getEmployeeMonthlyBranchBalance, validateLedgerMonth } from '@/lib/services/employeeLedgerService';
import { planEmployeeMonthCarryover } from '@/lib/hr/employeeMonthCarryover';
import { getCairoCalendarDate } from '@/lib/businessDate';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { executeEmployeeMonthCarryover, reverseEmployeeMonthCarryover, MonthCarryoverError, assertProductCarryoverPurposeClear } from '@/lib/services/employeeMonthCarryoverService';

async function authorize() {
  const auth=await requireAdmin();
  if(!isAuthResult(auth)) return auth;
  const page=await requirePageAccess('/admin/hr');
  if(!isAuthResult(page)) return page;
  const branch=await requireBranchOperationAccess();
  if(!isActiveBranchContext(branch)) return branch;
  if(branch.userId!==auth.userId || branch.tenantId!==auth.tenantId || page.tenantId!==auth.tenantId) {
    return NextResponse.json({error:'غير مصرح'}, {status:403});
  }
  return {auth,branch};
}
async function checkBranch(context: Awaited<ReturnType<typeof authorize>>,branchId:number) {
  if(context instanceof NextResponse) return context;
  const {auth,branch}=context;
  const tenantError=await branchAdminTenantScopeResponse({tenantId:auth.tenantId},branchId);
  if(tenantError) return tenantError;
  const [allowed,active]=await Promise.all([listUserValidBranchAccess(auth.userId),listActiveBranches()]);
  if(!active.some(b=>b.branchId===branchId)||
     !(branch.branchId===branchId||allowed.some(a=>a.branchId===branchId&&a.canOperate))) {
    return NextResponse.json({error:'غير مصرح بالتشغيل على هذا الفرع'}, {status:403});
  }
  return null;
}
export async function GET(request: NextRequest) {
  const context=await authorize();
  if(context instanceof NextResponse) return context;
  const {auth}=context;
  const q=request.nextUrl.searchParams;
  const empId=Number(q.get('empId')),branchId=Number(q.get('branchId'));
  const sourceMonth=q.get('sourceMonth')??'',destinationMonth=q.get('destinationMonth')??'';
  if(!Number.isSafeInteger(empId)||empId<=0||!Number.isSafeInteger(branchId)||branchId<=0||
     validateLedgerMonth(sourceMonth)||validateLedgerMonth(destinationMonth)||destinationMonth<=sourceMonth||
     sourceMonth>getCairoCalendarDate().slice(0,7)) {
    return NextResponse.json({error:'راجع الموظف والفرع والشهور المحددة'}, {status:400});
  }
  try {
    const denied=await checkBranch(context,branchId);
    if(denied)return denied;
    const db=await getPool();
    const employee=await db.request().input('emp',sql.Int,empId).input('tenant',sql.UniqueIdentifier,auth.tenantId)
      .query('SELECT EmpID,EmpName FROM dbo.TblEmp WHERE EmpID=@emp AND TenantId=@tenant');
    if(!employee.recordset[0]) return NextResponse.json({error:'الموظف غير موجود'}, {status:404});
    await withUnitOfWork(({transaction})=>assertProductCarryoverPurposeClear(transaction,{tenantId:auth.tenantId,userId:auth.userId,empId,branchId,months:[sourceMonth,destinationMonth]}));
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
      sourceMonth,destinationMonth,sourceBalance,destinationBalance,projection,executionEnabled:isEmployeeLedgerDualWriteEnabled()},
      {headers:{'Cache-Control':'private, no-store'}});
  } catch(error) {
    if(error instanceof MonthCarryoverError)return NextResponse.json({error:error.message},{status:409,headers:{'Cache-Control':'private, no-store'}});
    console.error('[employee-month-carryover preview]',error instanceof Error?error.message:'unknown');
    return NextResponse.json({error:'تعذر معاينة الترحيل — راجع الرصيد والشهور المحددة'}, {status:400});
  }
}

/** POST commits a linked debit/credit only; never creates a treasury movement. */
export async function POST(request: NextRequest) {
  const context=await authorize();
  if(context instanceof NextResponse) return context;
  try {
    const body=await request.json();
    if(!body||typeof body!=='object'||!Number.isSafeInteger(body.empId)||body.empId<=0||
       !Number.isSafeInteger(body.branchId)||body.branchId<=0||
       typeof body.sourceMonth!=='string'||typeof body.destinationMonth!=='string'||
       typeof body.amount!=='number'||typeof body.expectedSourceBalance!=='number'||
       typeof body.expectedDestinationBalance!=='number'||typeof body.requestKey!=='string') {
      return NextResponse.json({error:'بيانات الترحيل غير صالحة'}, {status:400});
    }
    const denied=await checkBranch(context,body.branchId);
    if(denied)return denied;
    try {
      planEmployeeMonthCarryover({sourceMonth:body.sourceMonth,destinationMonth:body.destinationMonth,
        sourceBalance:body.expectedSourceBalance,destinationBalance:body.expectedDestinationBalance,amount:body.amount});
    } catch(e) {
      return NextResponse.json({error:e instanceof Error?e.message:'بيانات الترحيل غير صالحة'}, {status:400});
    }
    const result=await executeEmployeeMonthCarryover({
      tenantId:context.auth.tenantId,userId:context.auth.userId,
      empId:body.empId,branchId:body.branchId,sourceMonth:body.sourceMonth,destinationMonth:body.destinationMonth,
      amount:body.amount,expectedSourceBalance:body.expectedSourceBalance,expectedDestinationBalance:body.expectedDestinationBalance,
      requestKey:body.requestKey,
    });
    return NextResponse.json(result,{status:result.idempotentReplay?200:201,headers:{'Cache-Control':'private, no-store'}});
  } catch(e) {
    if(e instanceof MonthCarryoverError)return NextResponse.json({error:e.message},{status:409});
    console.error('[employee-month-carryover execute]',e instanceof Error?e.message:'unknown');
    return NextResponse.json({error:'تعذر تنفيذ الترحيل. أعد المحاولة بنفس المعاينة للتحقق من العملية.'},{status:500});
  }
}

/** Reverse via compensating ledger entries; no cash or physical deletion. */
export async function PATCH(request: NextRequest) {
  const context=await authorize();
  if(context instanceof NextResponse)return context;
  try{
    const b=await request.json();
    if(!b||!Number.isSafeInteger(b.empId)||b.empId<=0||!Number.isSafeInteger(b.branchId)||b.branchId<=0||
       typeof b.reference!=='string'||typeof b.reason!=='string')
      return NextResponse.json({error:'بيانات العكس غير صالحة'},{status:400});
    const denied=await checkBranch(context,b.branchId);
    if(denied)return denied;
    const result=await reverseEmployeeMonthCarryover({tenantId:context.auth.tenantId,userId:context.auth.userId,
      empId:b.empId,branchId:b.branchId,reference:b.reference,reason:b.reason});
    return NextResponse.json(result,{headers:{'Cache-Control':'private, no-store'}});
  }catch(e){
    if(e instanceof MonthCarryoverError)return NextResponse.json({error:e.message},{status:409});
    console.error('[employee-month-carryover reverse]',e instanceof Error?e.message:'unknown');
    return NextResponse.json({error:'تعذر عكس الترحيل؛ أعد المحاولة بنفس المرجع'},{status:500});
  }
}
