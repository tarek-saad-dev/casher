import { rejectUnexpectedTreasuryBranch } from '@/lib/treasury/expectedBranchResponse';
import { buildReconciliationHistorySql, readReconciliationHistoryColumns, validateReconciliationHistoryFilter } from '@/lib/treasury/reconciliationHistorySql';
import { hasPermission } from '@/lib/permissions';
import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import sql from 'mssql';
import { executeAuditedAction, isAuditedActionError } from '@/lib/sensitiveActionAudit';
import { closeTreasuryDay } from '@/lib/actions/treasuryActions';
import { getSession } from '@/lib/session';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import type { 
  ReconciliationRequest, 
  ReconciliationResponse, 
  ReconciliationHistoryResponse,
  ReconciliationRecord,
  VarianceStatus 
} from '@/lib/types/treasury';

const VARIANCE_THRESHOLD = 50; // 50 ج.م acceptable variance

function formatDate(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  const date = typeof d === 'string' ? new Date(d) : d;
  if (isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
}

function getVarianceStatus(variance: number, systemAmount: number): VarianceStatus {
  const absVariance = Math.abs(variance);
  const percentage = systemAmount !== 0 ? (absVariance / Math.abs(systemAmount)) * 100 : 0;
  
  if (absVariance <= VARIANCE_THRESHOLD) {
    return 'acceptable';
  } else if (systemAmount !== 0 && percentage <= 5) {
    return 'warning';
  } else {
    return 'critical';
  }
}

/**
 * POST /api/treasury/reconciliation
 * Save end-of-day reconciliation
 */
export async function POST(request: NextRequest) {
  let db: sql.ConnectionPool | undefined;

  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'غير مصرح' }, { status: 401 });
    if (!hasPermission(session.UserLevel, 'day.close')) return NextResponse.json({ error: 'غير مصرح — لا تملك صلاحية إغلاق يوم العمل' }, { status: 403 });

    const { requireBranchOperatorContext } = await import('@/lib/branch/operationalGates');
    const { isActiveBranchContext } = await import('@/lib/branch/context');
    const branch = await requireBranchOperatorContext();
    if (!isActiveBranchContext(branch)) return branch;
    const branchMismatch = rejectUnexpectedTreasuryBranch(new URL(request.url).searchParams, branch.branchId);
    if (branchMismatch) return branchMismatch;

    db = await getPool();
    const body: ReconciliationRequest & { reason?: string } = await request.json();
    const { newDay, shiftMoveId, reconciliations, reason } = body;

    if (typeof newDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(newDay) || !Array.isArray(reconciliations) || reconciliations.length === 0) {
      return NextResponse.json({ error: 'البيانات المطلوبة غير مكتملة' }, { status: 400 });
    }

    const dayResult = await db.request()
      .input('newDay', sql.Date, newDay)
      .input('branchId', sql.Int, branch.branchId)
      .query(`
        SELECT TOP 1 ID, NewDay, Status, BranchID
        FROM dbo.TblNewDay
        WHERE NewDay = @newDay AND BranchID = @branchId
      `);
    const dayRow = dayResult.recordset[0];
    if (!dayRow) {
      return NextResponse.json({ error: 'اليوم المطلوب غير موجود في الفرع النشط' }, { status: 404 });
    }

    const auditResult = await executeAuditedAction({
      actionType: 'close_day',
      user: session,
      entityId: newDay,
      request,
      actionMethod: 'CLOSE_DAY',
      endpointPath: '/api/treasury/reconciliation',
      reason: reason || null,
      loadOldData: async () => {
        if (!dayRow) return null;
        const previousRecon = await db!.request().input('dayId', sql.Int, dayRow.ID).query(`
          SELECT r.ID, r.PaymentMethodID, pm.PaymentMethod, r.SystemAmount, r.CountedAmount,
                 (r.CountedAmount - r.SystemAmount) AS VarianceAmount, r.Notes
          FROM dbo.TblTreasuryCloseRecon r
          JOIN dbo.TblPaymentMethods pm ON r.PaymentMethodID = pm.PaymentID
          WHERE r.NewDay = @dayId
        `);
        return {
          newDay,
          dayStatus: dayRow.Status,
          previousReconciliations: previousRecon.recordset,
        };
      },
      execute: async (transaction) => closeTreasuryDay(transaction, {
        newDay,
        branchId: branch.branchId,
        shiftMoveId,
        reconciliations,
        closedByUserId: session.UserID,
      }),
      loadNewData: async (transaction, result) => {
        const newRecon = await new sql.Request(transaction)
          .input('dayId', sql.Int, dayRow.ID)
          .query(`
            SELECT r.ID, r.PaymentMethodID, pm.PaymentMethod, r.SystemAmount, r.CountedAmount,
                   (r.CountedAmount - r.SystemAmount) AS VarianceAmount, r.Notes
            FROM dbo.TblTreasuryCloseRecon r
            JOIN dbo.TblPaymentMethods pm ON r.PaymentMethodID = pm.PaymentID
            WHERE r.NewDay = @dayId
          `);
        return {
          newDay,
          reconciliationIds: result.reconciliationIds,
          variances: result.variances,
          closedByUserId: result.closedByUserId,
          reconciliations: newRecon.recordset,
        };
      },
    });

    const response: ReconciliationResponse = {
      success: true,
      reconciliationIds: auditResult.data.reconciliationIds,
      variances: auditResult.data.variances,
      message: 'تم حفظ قفل اليوم بنجاح',
    };

    return NextResponse.json({ ...response, auditId: auditResult.auditId });

  } catch (error) {
    if (isAuditedActionError(error)) {
      return NextResponse.json(
        { error: error.message, auditId: error.failedAuditId },
        { status: error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500 },
      );
    }
    console.error('[api/treasury/reconciliation] POST error:', error);
    return NextResponse.json(
      { error: 'فشل حفظ قفل اليوم' },
      { status: 500 }
    );
  }
}

/**
 * GET /api/treasury/reconciliation
 * Get reconciliation history
 */
export async function GET(request: NextRequest) {
  let db;
  
  try {
    // PHASE1D: never trust browser branchId — always filter by the session's active branch
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const searchParams = request.nextUrl.searchParams;
    const branchMismatch = rejectUnexpectedTreasuryBranch(searchParams, branch.branchId);
    if (branchMismatch) return branchMismatch;
    const filter = validateReconciliationHistoryFilter(searchParams);
    if (!filter) {
      return NextResponse.json({ error: 'تاريخ أو وردية غير صالحين' }, { status: 400 });
    }

    db = await getPool();
    // Metadata from the same SQL identity; an optional field is only read when the
    // actual table exposes it. No runtime schema migration or guessed column names.
    const metadata = await db.request().query<{ name: string }>(
      "SELECT name FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.TblTreasuryCloseRecon', N'U')"
    );
    const columns = readReconciliationHistoryColumns(metadata.recordset);
    const query = buildReconciliationHistorySql(columns, filter);
    if (!branch.tenantId) return NextResponse.json({ error: 'تعذر التحقق من جهة الفرع' }, { status: 403 });
    const queryRequest = db.request().input('branchId', sql.Int, branch.branchId)
      .input('tenantId', sql.UniqueIdentifier, branch.tenantId);
    if (filter.newDay !== null) queryRequest.input('newDay', sql.Date, filter.newDay);
    if (filter.shiftMoveId !== null) queryRequest.input('shiftMoveId', sql.Int, filter.shiftMoveId);

    const result = await queryRequest.query(query);
    
    if (result.recordset.some((row: { InvalidShiftLink: number; InvalidTenantLink: number }) => row.InvalidShiftLink !== 0 || row.InvalidTenantLink !== 0)) {
      throw new Error('Treasury reconciliation ownership mismatch');
    }
    const reconciliations: ReconciliationRecord[] = result.recordset.map((row: any) => {
      const variance = row.VarianceAmount || 0;
      const variancePercentage = row.SystemAmount !== 0 
        ? (variance / Math.abs(row.SystemAmount)) * 100 
        : 0;
      const status = getVarianceStatus(variance, row.SystemAmount);
      
      return {
        id: row.ID,
        newDay: formatDate(row.DayDate) ?? row.DayDate,
        dayDate: formatDate(row.DayDate) ?? row.DayDate,
        shiftMoveId: row.ShiftMoveID,
        shiftName: row.ShiftName,
        paymentMethodId: row.PaymentMethodID,
        paymentMethodName: row.PaymentMethod,
        systemAmount: row.SystemAmount,
        countedAmount: row.CountedAmount,
        varianceAmount: variance,
        variancePercentage,
        status,
        notes: row.Notes,
        closedByUserId: row.ClosedByUserID,
        closedByUserName: row.ClosedByUserName,
        closedAt: row.ClosedAt ?? null
      };
    });
    
    const response: ReconciliationHistoryResponse = {
      reconciliations
    };
    
    return NextResponse.json(response);
    
  } catch (error) {
    console.error('[api/treasury/reconciliation] GET error:', error);
    return NextResponse.json(
      { 
        error: 'فشل تحميل سجل القفل',
        details: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    );
  }
}
