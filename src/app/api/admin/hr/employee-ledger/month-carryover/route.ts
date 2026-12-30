import { UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE } from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';
import { productTargetFeatureScope } from '@/lib/sales/productTargetReleasePolicy';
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
import { readProductWithdrawalPurpose } from '@/lib/services/productTargetWithdrawalPurpose';
import { executeProductClaimRollover,productClaimSchemaAvailable,readProductClaimMovesForMonths } from '@/lib/services/productTargetClaimRolloverService';
import { ProductTargetLedgerError } from '@/lib/services/productTargetLedgerService';
import { executeEmployeeMonthCarryover, reverseEmployeeMonthCarryover, MonthCarryoverError, ordinaryMonthCarryoverCapacity } from '@/lib/services/employeeMonthCarryoverService';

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
async function recheckUnifiedCarryoverScope(tenantId:string,userId:number,branchId:number){
  const current=await authorize();
  if(current instanceof NextResponse||current.auth.tenantId!==tenantId||current.auth.userId!==userId||await checkBranch(current,branchId))
    throw new MonthCarryoverError('صلاحية الترحيل الموحد غير متاحة');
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
    if(q.get('purpose')==='product'){
      if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE)return NextResponse.json({error:'استخدم ترحيل الرصيد الموحد دون اختيار مصدر'},{status:409});
      if(!productTargetFeatureScope({tenantId:auth.tenantId,branchId}))return NextResponse.json({error:'تارجت المنتجات غير متاح لهذا الفرع'},{status:409,headers:{'Cache-Control':'private, no-store'}});
      const preview=await withUnitOfWork(async({transaction})=>{
        const scope={tenantId:auth.tenantId,actorUserId:auth.userId,branchId};
        const purpose=await readProductWithdrawalPurpose(transaction,scope,empId,sourceMonth,true);
        const sourceBalance=await getEmployeeMonthlyBranchBalance(empId,branchId,sourceMonth,transaction),destinationBalance=await getEmployeeMonthlyBranchBalance(empId,branchId,destinationMonth,transaction);
        const options=purpose.available?purpose.options:[];
        const selected=options.find(x=>x.postingId===Number(q.get('creditPostingId')));
        const raw=q.get('amount');const amount=selected?(raw===null?Math.min(selected.remainingMinor/100,Math.max(0,sourceBalance)):Number(raw)):0;
        const projection=amount>0&&selected&&amount*100<=selected.remainingMinor+0.000001?planEmployeeMonthCarryover({sourceMonth,destinationMonth,sourceBalance,destinationBalance,amount}):null;
        const executionEnabled=isEmployeeLedgerDualWriteEnabled()&&process.env.PRODUCT_TARGET_LEDGER_ENABLED==='true'&&process.env.PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED==='true'&&process.env.PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED==='true'&&await productClaimSchemaAvailable(transaction,scope);
        const moves=await readProductClaimMovesForMonths(transaction,scope,empId,sourceMonth,destinationMonth);
        return{empId,empName:employee.recordset[0].EmpName,branchId,sourceMonth,destinationMonth,sourceBalance,destinationBalance,projection,options,moves,selectedRemainingMinor:selected?.remainingMinor,executionEnabled};
      });
      return NextResponse.json(preview,{headers:{'Cache-Control':'private, no-store'}});
    }
    const ordinaryCapacity=await withUnitOfWork(({transaction})=>ordinaryMonthCarryoverCapacity(transaction,{tenantId:auth.tenantId,userId:auth.userId,empId,branchId,sourceMonth,destinationMonth}));
    const [sourceBalance,destinationBalance]=await Promise.all([
      getEmployeeMonthlyBranchBalance(empId,branchId,sourceMonth),
      getEmployeeMonthlyBranchBalance(empId,branchId,destinationMonth),
    ]);
    const raw=q.get('amount');
    const max=ordinaryCapacity===null?Math.max(0,sourceBalance):Math.min(Math.max(0,sourceBalance),ordinaryCapacity);
    const amount=raw===null?max:Number(raw);
    if(amount>max)throw new MonthCarryoverError('مبلغ الترحيل يتجاوز الرصيد العادي المتاح');
    const projection=amount>0&&sourceBalance>0
      ? planEmployeeMonthCarryover({sourceMonth,destinationMonth,sourceBalance,destinationBalance,amount})
      : null;
    return NextResponse.json({empId,empName:employee.recordset[0].EmpName,branchId,
      sourceMonth,destinationMonth,sourceBalance,destinationBalance,projection,executionEnabled:isEmployeeLedgerDualWriteEnabled()},
      {headers:{'Cache-Control':'private, no-store'}});
  } catch(error) {
    if(error instanceof MonthCarryoverError||error instanceof ProductTargetLedgerError)return NextResponse.json({error:error.message},{status:409,headers:{'Cache-Control':'private, no-store'}});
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
    if(body.purpose==='product'){
      if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE)return NextResponse.json({error:'استخدم ترحيل الرصيد الموحد دون اختيار مصدر'},{status:409});
      if(!productTargetFeatureScope({tenantId:context.auth.tenantId,branchId:body.branchId}))return NextResponse.json({error:'تارجت المنتجات غير متاح لهذا الفرع'},{status:409});
      if(!Number.isSafeInteger(body.creditPostingId)||body.creditPostingId<=0||!Number.isSafeInteger(body.expectedRemainingMinor)||body.expectedRemainingMinor<=0||typeof body.reason!=='string')return NextResponse.json({error:'اختر مستحق منتجات موثق'}, {status:400});
      const result=await executeProductClaimRollover({tenantId:context.auth.tenantId,actorUserId:context.auth.userId,branchId:body.branchId},{employeeId:body.empId,creditPostingId:body.creditPostingId,sourceMonth:body.sourceMonth,destinationMonth:body.destinationMonth,amountMinor:Math.round(body.amount*100),requestId:body.requestKey,reason:body.reason,expectedRemainingMinor:body.expectedRemainingMinor,expectedSourceBalance:body.expectedSourceBalance,expectedDestinationBalance:body.expectedDestinationBalance});
      return NextResponse.json(result,{status:result.idempotentReplay?200:201,headers:{'Cache-Control':'private, no-store'}});
    }
    if(body.purpose!==undefined&&body.purpose!=='ordinary')return NextResponse.json({error:'نوع الترحيل غير صالح'},{status:400});
    const result=await executeEmployeeMonthCarryover({
      tenantId:context.auth.tenantId,userId:context.auth.userId,
      empId:body.empId,branchId:body.branchId,sourceMonth:body.sourceMonth,destinationMonth:body.destinationMonth,
      amount:body.amount,expectedSourceBalance:body.expectedSourceBalance,expectedDestinationBalance:body.expectedDestinationBalance,
      requestKey:body.requestKey,
    },()=>recheckUnifiedCarryoverScope(context.auth.tenantId,context.auth.userId,body.branchId));
    return NextResponse.json(result,{status:result.idempotentReplay?200:201,headers:{'Cache-Control':'private, no-store'}});
  } catch(e) {
    if(e instanceof MonthCarryoverError||e instanceof ProductTargetLedgerError||(e as {statusCode?:number})?.statusCode===409)return NextResponse.json({error:e instanceof Error?e.message:'يحتاج مراجعة'},{status:409});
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
    if(b?.purpose==='product'){
      if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE)return NextResponse.json({error:'يلزم مراجعة ترحيل المنتجات السابق قبل عكسه'},{status:409});
      if(!Number.isSafeInteger(b.empId)||b.empId<=0||!Number.isSafeInteger(b.branchId)||b.branchId<=0||!Number.isSafeInteger(b.creditPostingId)||b.creditPostingId<=0||!Number.isSafeInteger(b.originalMoveId)||b.originalMoveId<=0||!Number.isSafeInteger(b.amountMinor)||b.amountMinor<=0||typeof b.reason!=='string'||typeof b.sourceMonth!=='string'||typeof b.destinationMonth!=='string'||typeof b.requestKey!=='string')return NextResponse.json({error:'بيانات عكس ترحيل المنتجات غير صالحة'},{status:400});
      const denied=await checkBranch(context,b.branchId);if(denied)return denied;
      if(!productTargetFeatureScope({tenantId:context.auth.tenantId,branchId:b.branchId}))return NextResponse.json({error:'تارجت المنتجات غير متاح لهذا الفرع'},{status:409});
      const result=await executeProductClaimRollover({tenantId:context.auth.tenantId,actorUserId:context.auth.userId,branchId:b.branchId},{employeeId:b.empId,creditPostingId:b.creditPostingId,sourceMonth:b.sourceMonth,destinationMonth:b.destinationMonth,amountMinor:b.amountMinor,requestId:b.requestKey,reason:b.reason,originalMoveId:b.originalMoveId});
      return NextResponse.json(result,{headers:{'Cache-Control':'private, no-store'}});
    }
    if(!b||!Number.isSafeInteger(b.empId)||b.empId<=0||!Number.isSafeInteger(b.branchId)||b.branchId<=0||
       typeof b.reference!=='string'||typeof b.reason!=='string')
      return NextResponse.json({error:'بيانات العكس غير صالحة'},{status:400});
    const denied=await checkBranch(context,b.branchId);
    if(denied)return denied;
    const result=await reverseEmployeeMonthCarryover({tenantId:context.auth.tenantId,userId:context.auth.userId,
      empId:b.empId,branchId:b.branchId,reference:b.reference,reason:b.reason},()=>recheckUnifiedCarryoverScope(context.auth.tenantId,context.auth.userId,b.branchId));
    return NextResponse.json(result,{headers:{'Cache-Control':'private, no-store'}});
  }catch(e){
    if(e instanceof MonthCarryoverError||e instanceof ProductTargetLedgerError||(e as {statusCode?:number})?.statusCode===409)return NextResponse.json({error:e instanceof Error?e.message:'يحتاج مراجعة'},{status:409});
    console.error('[employee-month-carryover reverse]',e instanceof Error?e.message:'unknown');
    return NextResponse.json({error:'تعذر عكس الترحيل؛ أعد المحاولة بنفس المرجع'},{status:500});
  }
}
