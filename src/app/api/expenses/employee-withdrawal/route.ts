import { readEmployeeExpensePolicy, EMPLOYEE_EXPENSE_BLOCKED } from '@/lib/hr/employeeExpensePolicy';
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireBranchOperationAccess } from '@/lib/branch/context';
import { getPool } from '@/lib/db';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { resolveExactEmployeeWithdrawal } from '@/lib/hr/exactEmployeeWithdrawal';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';

export async function GET(request: NextRequest) {
  const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers: {'Cache-Control':'private, no-store', Vary:'Cookie'} });
  try {
    const expense = await requirePageAccess('/expenses'), hr = await requirePageAccess('/admin/hr');
    if (!isAuthResult(expense) || !isAuthResult(hr) || expense.userId !== hr.userId || expense.tenantId !== hr.tenantId) return reply({},403);
    const branch = await requireBranchOperationAccess();
    if (!isActiveBranchContext(branch) || expense.activeBranchId !== branch.branchId) return reply({},403);
    const q = request.nextUrl.searchParams;
    const parse = (s: string | null) => s && /^[1-9][0-9]{0,9}$/.test(s) && Number(s) <= 2147483647 ? Number(s) : null;
    const employeeId = parse(q.get('employeeId')), branchId = parse(q.get('expectedBranchId'));
    if (!employeeId || branchId !== branch.branchId || q.getAll('employeeId').length !== 1 || q.getAll('expectedBranchId').length !== 1) return reply({},409);
    if (!isEmployeeLedgerDualWriteEnabled()) return reply({},409);
    const db = await getPool();
    const tenantId = await tenantIdForBranchContext(branch, db);
    if (tenantId !== expense.tenantId) return reply({},403);
    const mapping = await resolveExactEmployeeWithdrawal(db.request(), tenantId, employeeId);
    if(!mapping)return reply({},409);
    if(!(await readEmployeeExpensePolicy(db, tenantId, employeeId)).allowExpenses) return reply({error:EMPLOYEE_EXPENSE_BLOCKED,code:'EMPLOYEE_EXPENSE_BLOCKED'},409);
    // Product target is part of the employee's one balance (owner 2026-12-30):
    // no purpose choice, the withdrawal is deducted from that balance.
    return reply({...mapping,employeeId,branchId});
  } catch { return reply({},409); }
}
