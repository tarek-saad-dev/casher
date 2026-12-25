import { NextRequest, NextResponse } from 'next/server';
import {
  EmployeeTargetConflictError,
  deleteEmployeeTargetPlan,
} from '@/lib/payroll/employee-target';
import { requirePageAccess, isAuthResult } from '@/lib/api-auth';
import { requireBranchOperationAccess, isActiveBranchContext } from '@/lib/branch/context';

// DELETE /api/admin/employees/:id/target-settings/plans/:planId
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; planId: string }> },
) {
  try {
    const session = await requirePageAccess('/admin/hr');
    if (!isAuthResult(session)) return session;
    const branch=await requireBranchOperationAccess();
    if(!isActiveBranchContext(branch)) return branch;
    if(branch.branchId!==session.activeBranchId || branch.tenantId!==session.tenantId || branch.userId!==session.userId) return NextResponse.json({error:'غير مصرح'},{status:403});

    const { id, planId: planIdRaw } = await params;
    const empId = parseInt(id, 10);
    const planId = parseInt(planIdRaw, 10);
    if (Number.isNaN(empId) || Number.isNaN(planId)) {
      return NextResponse.json({ error: 'معرف غير صالح' }, { status: 400 });
    }

    const result = await deleteEmployeeTargetPlan(empId, planId, session.userId ?? null, session.tenantId, branch.branchId);
    return NextResponse.json({ success: true, ...result });
  } catch (err: unknown) {
    if (err instanceof EmployeeTargetConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err && typeof err === 'object' && 'status' in err && (err as { status: number }).status === 404) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'غير موجود' },
        { status: 404 },
      );
    }
    console.error(
      '[target-settings/plans] DELETE error:',
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json({ error: 'تعذّر مسح الخطة' }, { status: 500 });
  }
}
