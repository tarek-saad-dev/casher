import { NextRequest, NextResponse } from 'next/server';
import { executeAuditedAction, isAuditedActionError } from '@/lib/sensitiveActionAudit';
import { getExpenseSnapshot, deleteExpense, updateExpenseCategory } from '@/lib/actions/expenseActions';
import { cashMoveHardDeleteSuccessMessage } from '@/lib/services/cashMoveHardDeleteService';
import { EmployeeLedgerDualWriteError } from '@/lib/services/employeeLedgerDualWrite';
import { requireTenantSession } from '@/lib/api-auth';

// DELETE /api/expenses/[id]/category — Delete expense transaction
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const expenseId = parseInt(id);
    if (isNaN(expenseId)) {
      return NextResponse.json({ error: 'معرف المصروف غير صالح' }, { status: 400 });
    }

    const user = await requireTenantSession();
    if (user instanceof NextResponse) return user;
    if (!user.TenantId) return NextResponse.json({ error: 'غير مصرح' }, { status: 401 });
    const sessionTenantId = user.TenantId;

    const { loadAndAuthorizeFinancialMutation, financialNotFoundResponse } = await import(
      '@/lib/branch/financialOwnership'
    );

    const body = await req.json().catch(() => ({}));
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

    if (!reason) {
      return NextResponse.json(
        { success: false, error: 'سبب حذف المصروف مطلوب' },
        { status: 400 }
      );
    }

    const loaded = await loadAndAuthorizeFinancialMutation(
      user.UserID,
      { kind: 'cash_move', id: expenseId },
      body,
    );
    if (!loaded.ok) return loaded.response;

    const auditResult = await executeAuditedAction({
      actionType: 'delete_expense',
      user,
      entityId: expenseId,
      request: req,
      actionMethod: 'DELETE',
      endpointPath: `/api/expenses/${expenseId}/category`,
      reason,
      loadOldData: async (transaction) => {
        const snap = await getExpenseSnapshot(transaction, expenseId);
        if (!snap || Number(snap.BranchID) !== Number(loaded.ownership.branchId)) return null;
        return snap as unknown as Record<string, unknown>;
      },
      execute: async (transaction) =>
        deleteExpense(transaction, expenseId, loaded.ownership.branchId, {
          tenantId: sessionTenantId,
          userId: user.UserID,
        }),
      loadNewData: async () => null,
    });

    if (!auditResult.data) {
      return financialNotFoundResponse();
    }

    const ledgerDeletedCount = Number(auditResult.data.ledgerDeletedCount ?? 0);
    const settlementDeleted = Boolean(auditResult.data.settlementDeleted);
    const settlementLedgerDeletedCount = Number(
      auditResult.data.settlementLedgerDeletedCount ?? 0,
    );
    const totalLedgerDeleted = ledgerDeletedCount + settlementLedgerDeletedCount;

    let message = cashMoveHardDeleteSuccessMessage(totalLedgerDeleted);
    if (settlementDeleted) {
      message =
        totalLedgerDeleted > 0
          ? 'تم حذف الخصم وإيراد المعادلة المقابل، وحذف تأثيرهما من دفتر الموظفين.'
          : 'تم حذف الخصم وإيراد المعادلة المقابل بنجاح.';
    }

    return NextResponse.json({
      success: true,
      message,
      ledgerDeletedCount: totalLedgerDeleted,
      settlementDeleted,
      settlementCashMoveId: auditResult.data.settlementCashMoveId ?? null,
      settlementLedgerDeletedCount,
      deletedId: expenseId,
      auditId: auditResult.auditId,
    });
  } catch (err: unknown) {
    if (isAuditedActionError(err)) {
      const isValidation = err.message.includes('تتطلب سبباً') || err.message.includes('مطلوب');
      return NextResponse.json(
        { success: false, error: err.message, auditId: err.failedAuditId },
        { status: err.statusCode === 409 ? 409 : isValidation ? 400 : 500 }
      );
    }
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/expenses/[id]/category] DELETE error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// PUT /api/expenses/[id]/category — Update expense category while preserving original date
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const expenseId = parseInt(id);
    if (isNaN(expenseId)) {
      return NextResponse.json({ error: 'معرف المصروف غير صالح' }, { status: 400 });
    }

    const user = await requireTenantSession();
    if (user instanceof NextResponse) return user;

    const { loadAndAuthorizeFinancialMutation, financialNotFoundResponse } = await import(
      '@/lib/branch/financialOwnership'
    );

    const body = await req.json();
    const { ExpINID, reason } = body;

    if (!ExpINID) {
      return NextResponse.json({ error: 'يجب تحديد الفئة الجديدة' }, { status: 400 });
    }

    const loaded = await loadAndAuthorizeFinancialMutation(
      user.UserID,
      { kind: 'cash_move', id: expenseId },
      body,
    );
    if (!loaded.ok) return loaded.response;

    const auditResult = await executeAuditedAction({
      actionType: 'edit_expense',
      user,
      entityId: expenseId,
      request: req,
      actionMethod: 'PUT',
      endpointPath: `/api/expenses/${expenseId}/category`,
      reason: reason || null,
      loadOldData: async (transaction) => {
        const snap = await getExpenseSnapshot(transaction, expenseId);
        if (!snap || Number(snap.BranchID) !== Number(loaded.ownership.branchId)) return null;
        return snap as unknown as Record<string, unknown>;
      },
      execute: async (transaction) =>
        updateExpenseCategory(
          transaction,
          expenseId,
          Number(ExpINID),
          loaded.ownership.branchId,
          user.UserID,
        ),
      loadNewData: async (transaction) =>
        getExpenseSnapshot(transaction, expenseId) as unknown as Record<string, unknown> | null,
    });

    if (!auditResult.data) {
      return financialNotFoundResponse();
    }

    const data = auditResult.data as { ExpINID: number; invDate?: string | Date } | undefined;

    return NextResponse.json({
      success: true,
      message: 'تم تحديث تصنيف المصروف بنجاح',
      updatedId: expenseId,
      auditId: auditResult.auditId,
      expense: {
        ID: expenseId,
        ExpINID: data?.ExpINID ?? Number(ExpINID),
        invDate: data?.invDate,
      },
    });
  } catch (err: unknown) {
    if (err instanceof EmployeeLedgerDualWriteError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    if (isAuditedActionError(err)) {
      return NextResponse.json(
        { error: err.message, auditId: err.failedAuditId },
        { status: err.statusCode || 500 },
      );
    }
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/expenses/[id]/category] PUT error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
