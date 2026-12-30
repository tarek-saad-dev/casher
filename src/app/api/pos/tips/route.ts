import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { scheduleEmployeeTipWhatsApp } from '@/lib/services/employeeAdvanceWhatsAppNotify';
import {
  EmployeeTipError,
  executeEmployeeTip,
} from '@/lib/services/employeeTipService';
import { branchErrorResponse } from '@/lib/branch/operationalGates';
import { requireOperationalSnapshot } from '@/modules/operations/application/OperationalContextService';
import { assertLegacyBranchInTenant, isTenantContextError } from '@/platform/tenant/tenantContext';
import { finalizeCurrentFinancialWrite } from '@/lib/branch/financialOwnershipPolicy';
import { resolveEmployeeCashRequestKey, EmployeeCashCommandInputError, EmployeeCashCommandConflict } from '@/apps/treasury/public/employeeCashReceiptIdempotency';

/**
 * POST /api/pos/tips
 * Record tip from overpayment: cash-in (تبس) + employee ledger credit.
 *
 * Body: { empId, invoiceTotal, amountPaid, paymentMethodId }
 *
 * Date/branch ownership always come from the OPEN ShiftSession (operational
 * branch), never ViewBranch or a browser calendar date.
 */
export async function POST(request: NextRequest) {
  const auth = await requirePageAccess('/income/pos');
  if (!isAuthResult(auth)) return auth;

  try {
    const body = await request.json();
    const idempotencyKey=resolveEmployeeCashRequestKey(request.headers.get('idempotency-key'),body.idempotencyKey);
    const empId = Number(body.empId);
    const invoiceTotal = Number(body.invoiceTotal);
    const amountPaid = Number(body.amountPaid);
    const paymentMethodId = Number(body.paymentMethodId);

    // Bind to the signed tenant before SHIFT resolution can catch up a business day.
    // The explicit branch argument rejects a global open shift elsewhere before that side effect.
    await assertLegacyBranchInTenant(auth.tenantId, auth.activeBranchId);
    const snapshot = await requireOperationalSnapshot({
      userId: auth.userId, branchId: auth.activeBranchId, scope: 'SHIFT',
    });
    // SHIFT resolution re-reads after catch-up. A concurrent handoff cannot change ownership.
    if (!snapshot.day || !snapshot.shift || snapshot.context.branchId !== auth.activeBranchId ||
        snapshot.shift.branchId !== auth.activeBranchId || snapshot.shift.userId !== auth.userId) {
      return NextResponse.json({ error: 'الوردية لا تنتمي للفرع النشط', code: 'SHIFT_BRANCH_MISMATCH' }, { status: 400 });
    }
    await assertLegacyBranchInTenant(auth.tenantId, snapshot.context.branchId);
    const gated = { branch: { branchId: snapshot.context.branchId }, day: snapshot.day, shift: snapshot.shift };
    const owned = finalizeCurrentFinancialWrite('pos.tip', gated, body);
    if (!owned.ok) return owned.response;
    if (!gated.shift || owned.ownership.shiftMoveId == null) {
      return NextResponse.json(
        { error: 'لا يوجد وردية مفتوحة لهذا المستخدم — لا يمكن تسجيل بقشيش', code: 'NO_OPEN_SHIFT' },
        { status: 400 },
      );
    }

    const result = await executeEmployeeTip({
      expectedTenantId: auth.tenantId,
      empId,
      invoiceTotal,
      amountPaid,
      paymentMethodId,
      date: owned.ownership.businessDate!,
      createdByUserId: auth.userId,
      branchId: owned.ownership.branchId,
      businessDayId: owned.ownership.businessDayId,
      shiftMoveId: owned.ownership.shiftMoveId,
      idempotencyKey,
    });

    if(!result.idempotentReplay) scheduleEmployeeTipWhatsApp({
      empId,
      employeeName: result.employeeName,
      invID: result.invID,
      tipAmount: result.tipAmount,
      invoiceTotal: result.invoiceTotal,
      amountPaid: result.amountPaid,
      newBalance: result.newBalance,
      paymentMethodId,
      branchId: owned.ownership.branchId,
    });

    return NextResponse.json({ ...result, tipWhatsApp: !result.idempotentReplay }, { status: result.idempotentReplay ? 200 : 201 });
  } catch (error: unknown) {
    if (isTenantContextError(error)) return NextResponse.json({error:error.publicMessage,code:error.publicCode},{status:error.status});
    const branchError=branchErrorResponse(error);
    if (branchError) return branchError;
    if(error instanceof EmployeeCashCommandConflict || error instanceof EmployeeCashCommandInputError) return NextResponse.json({error:error.message},{status:error instanceof EmployeeCashCommandConflict?409:400});
    if (error instanceof EmployeeTipError) {
      const status = error.message.includes('EMP_LEDGER_DUAL_WRITE_ENABLED')
        ? 503
        : error.message.includes('add-employee-ledger-tip-reason')
          ? 503
          : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[api/pos/tips] POST error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
