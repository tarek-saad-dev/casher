import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import {
  EmployeeLedgerFundingError,
  executeEmployeeFunding,
} from '@/lib/services/employeeLedgerFundingService';
import { requireBranchOperationAccess } from '@/lib/branch/context';
import { resolveBranchDayForDate } from '@/lib/branch/operationalGates';
import { finalizeHistoricalFinancialWrite } from '@/lib/branch/financialOwnershipPolicy';
import {assertLegacyBranchInTenant,isTenantContextError} from '@/platform/tenant/tenantContext';
import { resolveEmployeeCashRequestKey, EmployeeCashCommandInputError, EmployeeCashCommandConflict } from '@/apps/treasury/public/employeeCashReceiptIdempotency';

/**
 * POST /api/admin/hr/employee-ledger/employee-funding
 * Record employee-to-business funding — cash-in + ledger credit liability.
 */
export async function POST(request: NextRequest) {
  const auth = await requirePageAccess('/admin/hr');
  if (!isAuthResult(auth)) return auth;

  try {
    const body = await request.json();
    const idempotencyKey=resolveEmployeeCashRequestKey(request.headers.get('idempotency-key'),body.idempotencyKey);
    const empId = Number(body.empId);
    const amount = Number(body.amount);
    const paymentMethodId = Number(body.paymentMethodId);
    const date = String(body.date ?? '').trim();
    const notes = body.notes != null ? String(body.notes) : undefined;

    // Never trust browser branchId — resolve ownership from gated session context.
    const branch = await requireBranchOperationAccess();
    if (branch instanceof NextResponse) return branch;
    await assertLegacyBranchInTenant(auth.tenantId,branch.branchId);
    const dayResolution = await resolveBranchDayForDate(branch.branchId, date);
    if (!dayResolution.ok) return dayResolution.response;
    const historical = finalizeHistoricalFinancialWrite(branch.branchId, dayResolution.day, body);
    if (!historical.ok) return historical.response;

    const result = await executeEmployeeFunding({
      empId,
      amount,
      paymentMethodId,
      date: historical.ownership.businessDate,
      notes,
      createdByUserId: auth.userId,
      branchId: historical.ownership.branchId,
      businessDayId: historical.ownership.businessDayId,
      idempotencyKey,
      expectedTenantId:auth.tenantId,
    });

    return NextResponse.json(result, { status: result.idempotentReplay ? 200 : 201 });
  } catch (error: unknown) {
    if(isTenantContextError(error))return NextResponse.json({error:error.publicMessage,code:error.publicCode},{status:error.status});
    if(error instanceof EmployeeCashCommandConflict || error instanceof EmployeeCashCommandInputError) return NextResponse.json({error:error.message},{status:error instanceof EmployeeCashCommandConflict?409:400});
    if (error instanceof EmployeeLedgerFundingError) {
      const status = error.message.includes('EMP_LEDGER_DUAL_WRITE_ENABLED') ? 503 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[api/admin/hr/employee-ledger/employee-funding] POST error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
