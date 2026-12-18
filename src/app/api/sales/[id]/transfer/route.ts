import { NextRequest, NextResponse } from 'next/server';
import { requireTenantSession } from '@/lib/api-auth';
import { getPool, sql } from '@/lib/db';
import { executeAuditedAction, isAuditedActionError } from '@/lib/sensitiveActionAudit';
import { assertTransferAccess, positiveSqlId, readTransferOwnership, transferInvoiceBranch } from '@/lib/sales/transferInvoiceBranch';

import { enqueueTargetRecalcFromInvoiceSnapshots, tryProcessAfterInvoiceCommit } from '@/lib/payroll/employee-target/employee-target-invoice-sync';
import type { TargetRecalcScope } from '@/lib/payroll/employee-target/employee-target-recalc-scope';

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const user = await requireTenantSession();
  if (user instanceof NextResponse) return user;
  const invoice = Number((await params).id);
  if (!positiveSqlId(invoice)) return NextResponse.json({ error: 'رقم فاتورة غير صالح' }, { status: 400 });
  try {
    const db = await getPool();
    const result = await db.request()
      .input('invoice', sql.Int, invoice).input('source', sql.Int, user.ActiveBranchID)
      .input('user', sql.Int, user.UserID).input('tenant', sql.UniqueIdentifier, user.TenantId)
      .query(`
        SELECT h.invID FROM dbo.TblinvServHead h
        JOIN dbo.TblUserBranchAccess a ON a.BranchID=h.BranchID AND a.UserID=@user
        WHERE h.invID=@invoice AND h.invType=N'مبيعات' AND h.BranchID=@source
          AND a.IsActive=1 AND a.CanOperate=1 AND a.ValidFrom<=SYSUTCDATETIME()
          AND (a.ValidTo IS NULL OR a.ValidTo>SYSUTCDATETIME());
        SELECT b.BranchID,b.BranchName,s.ID AS ShiftID,u.UserName
        FROM dbo.TblinvServHead h
        JOIN dbo.TblNewDay src ON src.ID=h.BusinessDayID AND src.BranchID=h.BranchID AND src.Status=1
        JOIN dbo.TblNewDay dst ON dst.NewDay=src.NewDay AND dst.Status=1 AND dst.BranchID<>src.BranchID
        JOIN dbo.TblBranch b ON b.BranchID=dst.BranchID AND b.IsActive=1
        JOIN dbo.Location l ON l.LegacyBranchId=b.BranchID AND l.TenantId=@tenant AND l.Status=N'active'
        JOIN dbo.TblUserBranchAccess a ON a.BranchID=b.BranchID AND a.UserID=@user AND a.IsActive=1 AND a.CanOperate=1
          AND a.ValidFrom<=SYSUTCDATETIME() AND (a.ValidTo IS NULL OR a.ValidTo>SYSUTCDATETIME())
        JOIN dbo.TblShiftMove s ON s.BranchID=b.BranchID AND s.BusinessDayID=dst.ID AND s.Status=1
        LEFT JOIN dbo.TblUser u ON u.UserID=s.UserID
        WHERE h.invID=@invoice AND h.invType=N'مبيعات' AND h.BranchID=@source
        ORDER BY b.BranchName,s.ID;
      `);
    if (!result.recordsets[0]?.length) return NextResponse.json({ error: 'الفاتورة غير موجودة' }, { status: 404 });
    return NextResponse.json({ destinations: result.recordsets[1] ?? [] });
  } catch {
    return NextResponse.json({ error: 'تعذر تحميل الفروع المتاحة' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: Params) {
  const user = await requireTenantSession();
  if (user instanceof NextResponse) return user;
  const invoiceId = Number((await params).id);
  const body = await req.json().catch(() => null);
  if (!positiveSqlId(invoiceId) || !positiveSqlId(body?.branchId) || !positiveSqlId(body?.shiftId)
    || typeof body?.reason !== 'string' || !body.reason.trim() || body.reason.length > 500) {
    return NextResponse.json({ error: 'اختر الفرع والوردية وأدخل سبب النقل' }, { status: 400 });
  }
  try {
    const args = { invoiceId, sourceBranchId: user.ActiveBranchID, targetBranchId: body.branchId,
      targetShiftId: body.shiftId, userId: user.UserID, tenantId: user.TenantId,
      actor: { actorType: 'staff' as const, actorId: String(user.UserID), tenantId: user.TenantId,
        membershipId: user.MembershipId, viewLocationId: null } };
    let scopes: TargetRecalcScope[] = [];
    const result = await executeAuditedAction({
      actionType: 'transfer_invoice_branch', user, entityId: invoiceId, request: req,
      reason: body.reason.trim(), actionMethod: 'POST', endpointPath: `/api/sales/${invoiceId}/transfer`,
      loadOldData: async tx => {
        await assertTransferAccess(tx, args);
        return readTransferOwnership(tx, invoiceId, args.sourceBranchId);
      },
      execute: async tx => transferInvoiceBranch(tx, args),
      loadNewData: async (_tx, data) => data,
      beforeCommit: async ({ transaction, oldData, result }) => {
        scopes = await enqueueTargetRecalcFromInvoiceSnapshots({
          transaction,
          beforeSnapshot: { ...oldData, details: result.details },
          afterSnapshot: result,
          reason: 'invoice_branch_transfer',
          sourceType: 'TblinvServHead', sourceRef: String(invoiceId),
        });
      },
    });
    void tryProcessAfterInvoiceCommit({ scopes, actorUserId: user.UserID });
    return NextResponse.json({ success: true, auditId: result.auditId });
  } catch (error) {
    if (isAuditedActionError(error)) return NextResponse.json({ error: error.statusCode < 500 ? error.message : 'تعذر نقل الفاتورة' }, { status: error.statusCode });
    return NextResponse.json({ error: 'تعذر نقل الفاتورة' }, { status: 500 });
  }
}
