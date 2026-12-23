import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin, requirePageAccess } from '@/lib/api-auth';
import { requireBranchOperationAccess, isActiveBranchContext } from '@/lib/branch/context';
import { listUserValidBranchAccess, listActiveBranches } from '@/lib/branch/repository';
import { getCairoMonthCloseAwareDate } from '@/lib/businessDate';
import { resolveLegacyBranchTenantId, requireMasterDataTenantId } from '@/platform/masterData/tenantScope';
import { resolveBranchDayForDate } from '@/lib/branch/operationalGates';
import {
  EmployeeLedgerInterBranchSettlementError,
  executeInterBranchSettlement,
  listInterBranchSettlements,
  previewInterBranchSettlement,
  voidInterBranchSettlement,
  type SettlementType,
} from '@/lib/services/employeeLedgerInterBranchSettlementService';

async function resolveAccessibleBranchIds(userId: number, tenantId: string): Promise<number[]> {
  const [access, active] = await Promise.all([
    listUserValidBranchAccess(userId),
    listActiveBranches(),
  ]);
  const activeIds = new Set(active.map((b) => b.branchId));
  const ids = access
    .filter(
      (a) =>
        activeIds.has(a.branchId) &&
        a.canOperate && a.canViewReports,
    )
    .map((a) => a.branchId);
  const allowed:number[]=[];
  for(const id of ids) {try {if(await resolveLegacyBranchTenantId(id)===tenantId) allowed.push(id);}catch{/* ambiguous branch not authorized */}}
  return [...new Set(allowed)];
}

function parsePositiveInt(raw: unknown, label: string): number {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new EmployeeLedgerInterBranchSettlementError(`${label} غير صالح`);
  }
  return Math.trunc(n);
}

/**
 * GET ?empId=&month=YYYY-MM&sourceBranchId=&destBranchId=
 * Preview settleable pairs / selected pair (month-scoped, same as employee-ledger).
 * GET ?empId=&list=1 — settlement history
 */
export async function GET(request: NextRequest) {
  const auth = await requirePageAccess('/admin/hr');
  if (!isAuthResult(auth)) return auth;

  try {
    const branch = await requireBranchOperationAccess();
    if (!isActiveBranchContext(branch)) return branch;

    const { searchParams } = new URL(request.url);
    const empId = parsePositiveInt(searchParams.get('empId'), 'الموظف');

    const tenantId=requireMasterDataTenantId(auth.tenantId,'employee settlement read');
    if(branch.tenantId?.toLowerCase()!==tenantId) return NextResponse.json({error:'نطاق الفرع غير متاح'},{status:403});
    const authorizedBranchIds=await resolveAccessibleBranchIds(branch.userId,tenantId);
    if (searchParams.get('list') === '1') {
      const rows = await listInterBranchSettlements({ empId,tenantId,authorizedBranchIds,payrollMonth:searchParams.get('month')??undefined });
      return NextResponse.json({ empId, settlements: rows });
    }

    const payrollMonth = String(searchParams.get('month') ?? '').trim();
    if (!payrollMonth) {
      throw new EmployeeLedgerInterBranchSettlementError('شهر التسوية مطلوب');
    }

    const sourceRaw = searchParams.get('sourceBranchId');
    const destRaw = searchParams.get('destBranchId');
    const preview = await previewInterBranchSettlement({
      empId, tenantId, authorizedBranchIds,
      payrollMonth,
      sourceBranchId: sourceRaw ? parsePositiveInt(sourceRaw, 'فرع المصدر') : null,
      destBranchId: destRaw ? parsePositiveInt(destRaw, 'فرع الوجهة') : null,
    });
    return NextResponse.json(preview);
  } catch (error: unknown) {
    if (error instanceof EmployeeLedgerInterBranchSettlementError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[inter-branch-settlement GET]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * POST — execute settlement (admin only).
 * Body: empId, sourceBranchId, destBranchId, amount, date, settlementType,
 *       paymentMethodId?, notes?, idempotencyKey?
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const page = await requirePageAccess('/admin/hr');
  if (!isAuthResult(page)) return page;

  try {
    const sessionBranch = await requireBranchOperationAccess();
    if (!isActiveBranchContext(sessionBranch)) return sessionBranch;

    const body = await request.json();
    const empId = parsePositiveInt(body.empId, 'الموظف');
    const sourceBranchId = parsePositiveInt(body.sourceBranchId, 'فرع المصدر');
    const destBranchId = parsePositiveInt(body.destBranchId, 'فرع الوجهة');
    const amount = Number(body.amount);
    const settlementDate = String(body.date ?? body.settlementDate ?? '').trim();
    const payrollMonth = String(body.month ?? body.payrollMonth ?? '').trim();
    if (!payrollMonth || settlementDate!==getCairoMonthCloseAwareDate() || settlementDate.slice(0,7)!==payrollMonth || !Number.isFinite(amount) || amount<=0 || Math.abs(amount*100-Math.round(amount*100))>1e-6 || !Number.isSafeInteger(body.paymentMethodId) || body.paymentMethodId<=0) {
      throw new EmployeeLedgerInterBranchSettlementError('راجع تاريخ اليوم وطريقة الدفع والمبلغ بالقرش');
    }
    const settlementType = String(body.settlementType ?? '') as SettlementType;
    if (settlementType !== 'cash_transfer' || body.cashConfirmed!==true) {
      throw new EmployeeLedgerInterBranchSettlementError('نوع التسوية غير صالح');
    }

    const tenantId=requireMasterDataTenantId(auth.tenantId,'employee settlement write');
    if(sessionBranch.tenantId?.toLowerCase()!==tenantId) return NextResponse.json({error:'نطاق الفرع غير متاح'},{status:403});
    const accessible = await resolveAccessibleBranchIds(sessionBranch.userId,tenantId);
    if (!accessible.includes(sourceBranchId) || !accessible.includes(destBranchId)) {
      return NextResponse.json({ error: 'غير مصرح بالوصول لأحد الفرعين' }, { status: 403 });
    }

    const sourceDay = await resolveBranchDayForDate(sourceBranchId, settlementDate);
    if (!sourceDay.ok) return sourceDay.response;
    const destDay = await resolveBranchDayForDate(destBranchId, settlementDate);
    if (!destDay.ok) return destDay.response;

    const result = await executeInterBranchSettlement({
      empId,tenantId,cashConfirmed:true,
      sourceBranchId,
      destBranchId,
      amount,
      settlementDate,
      payrollMonth,
      settlementType,
      paymentMethodId:
        body.paymentMethodId != null ? Number(body.paymentMethodId) : null,
      sourceBusinessDayId: sourceDay.day.id,
      destBusinessDayId: destDay.day.id,
      notes: body.notes != null ? String(body.notes) : undefined,
      idempotencyKey: body.idempotencyKey != null ? String(body.idempotencyKey) : undefined,
      createdByUserId: auth.userId,
    });

    return NextResponse.json(result, { status: result.idempotentReplay ? 200 : 201 });
  } catch (error: unknown) {
    if (error instanceof EmployeeLedgerInterBranchSettlementError) {
      const status = error.message.includes('EMP_LEDGER_DUAL_WRITE_ENABLED') ? 503 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[inter-branch-settlement POST]', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * DELETE — void settlement via reversal transaction (admin only).
 * Body: settlementId, voidReason, date?
 */
export async function DELETE(request: NextRequest) {
  const auth = await requireAdmin();
  if (!isAuthResult(auth)) return auth;
  const page = await requirePageAccess('/admin/hr');
  if (!isAuthResult(page)) return page;

  try {
    const session=await requireBranchOperationAccess();if(!isActiveBranchContext(session))return session;
    const tenantId=requireMasterDataTenantId(auth.tenantId,'employee settlement reversal');
    if(session.tenantId?.toLowerCase()!==tenantId) return NextResponse.json({error:'نطاق الفرع غير متاح'},{status:403});
    const authorizedBranchIds=await resolveAccessibleBranchIds(session.userId,tenantId);
    const body=await request.json();
    if(body.cashConfirmed!==true||body.paymentMethodId!=null||body.date!=null)return NextResponse.json({error:'أكد التحويل النقدي العكسي دون تغيير التاريخ أو طريقة الدفع'},{status:400});
    const settlementId=parsePositiveInt(body.settlementId,'رقم التسوية');
    const voidReason=String(body.voidReason??'').trim();if(voidReason.length<3||voidReason.length>200)return NextResponse.json({error:'سبب العكس مطلوب'},{status:400});
    if(!authorizedBranchIds.length)return NextResponse.json({error:'نطاق الفرع غير متاح'},{status:403});
    const {getPool,sql}=await import('@/lib/db');
    const db=await getPool();const req=db.request().input('id',sql.BigInt,settlementId).input('tenant',sql.UniqueIdentifier,tenantId);
    authorizedBranchIds.forEach((v,i)=>req.input('b'+i,sql.Int,v));const scope=authorizedBranchIds.map((_,i)=>'@b'+i).join(',');
    const selection=await req.query(`SELECT s.SourceBranchID,s.DestBranchID FROM dbo.TblEmpBranchSettlement s JOIN dbo.TblEmp e ON e.EmpID=s.EmpID AND e.TenantId=@tenant WHERE s.SettlementID=@id AND s.SourceBranchID IN (${scope}) AND s.DestBranchID IN (${scope}) AND s.SettlementType=N'cash_transfer'`);
    if(selection.recordset.length!==1)return NextResponse.json({error:'التسوية النقدية غير متاحة'},{status:404});
    const date=getCairoMonthCloseAwareDate();const row=selection.recordset[0];
    const source=await resolveBranchDayForDate(Number(row.SourceBranchID),date);if(!source.ok)return source.response;
    const dest=await resolveBranchDayForDate(Number(row.DestBranchID),date);if(!dest.ok)return dest.response;
    return NextResponse.json(await voidInterBranchSettlement({settlementId,tenantId,authorizedBranchIds,cashConfirmed:true,settlementDate:date,voidReason,voidedByUserId:auth.userId,sourceBusinessDayId:source.day.id,destBusinessDayId:dest.day.id}));
  }catch(error){
    return NextResponse.json({error:error instanceof EmployeeLedgerInterBranchSettlementError?error.message:'تعذر عكس التسوية'},{status:400});
  }
}
