import { NextRequest, NextResponse } from 'next/server';
import { rejectUnexpectedTreasuryBranch } from '@/lib/treasury/expectedBranchResponse';
import { getPool } from '@/lib/db';
import sql from 'mssql';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import type { TreasuryMovementsResponse, TreasuryMovement } from '@/lib/types/treasury';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';
import { applyInternalPaymentTransferSql, unverifiedInternalTransferCandidateSql } from '@/lib/treasury/internalPaymentTransferSql';

/**
 * GET /api/treasury/movements
 * Get detailed treasury movements with pagination
 * 
 * Query params:
 * - newDay: business day number
 * - dateFrom: start date (YYYY-MM-DD)
 * - dateTo: end date (YYYY-MM-DD)
 * - shiftMoveId: specific shift
 * - userId: filter by user
 * - page: page number (default 1)
 * - pageSize: items per page (default 50)
 */
export async function GET(request: NextRequest) {
  let db;
  
  try {
    // PHASE1D: never trust browser branchId — always filter by the session's active branch
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    const branchMismatch = rejectUnexpectedTreasuryBranch(request.nextUrl.searchParams, branch.branchId);
    if (branchMismatch) return branchMismatch;

    db = await getPool();
    
    const searchParams = request.nextUrl.searchParams;
    const newDay = searchParams.get('newDay') || null;
    const dateFrom = searchParams.get('dateFrom');
    const dateTo = searchParams.get('dateTo');
    const shiftMoveId = searchParams.get('shiftMoveId') ? parseInt(searchParams.get('shiftMoveId')!) : null;
    const userId = searchParams.get('userId') ? parseInt(searchParams.get('userId')!) : null;
    const page = searchParams.get('page') ? parseInt(searchParams.get('page')!) : 1;
    const pageSize = searchParams.get('pageSize') ? parseInt(searchParams.get('pageSize')!) : 50;
    // paymentMethodKey is the stable identifier: 'unassigned' for NULL PaymentMethodID,
    // or a numeric string for a real payment method.
    const paymentMethodKeyParam = searchParams.get('paymentMethodKey') ?? searchParams.get('paymentMethodId');
    const isUnassigned = paymentMethodKeyParam === 'unassigned';
    const paymentMethodId =
      !isUnassigned && paymentMethodKeyParam != null
        ? parseInt(paymentMethodKeyParam, 10)
        : null;
    // Fall back: if parseInt produced NaN treat as no filter
    const hasPaymentFilter = isUnassigned || (paymentMethodId !== null && !isNaN(paymentMethodId));

    // Build WHERE clause
    const whereConditions: string[] = ['cm.BranchID = @branchId'];
    const params: Record<string, string | number> = {};

    appendTreasuryCashMoveFilters(whereConditions, params, {
      newDay,
      dateFrom,
      dateTo,
      shiftMoveId,
      userId,
    });

    if (hasPaymentFilter) {
      if (isUnassigned) {
        // Return rows where PaymentMethodID is NULL or has no matching payment method
        whereConditions.push('cm.PaymentMethodID IS NULL');
      } else {
        whereConditions.push('cm.PaymentMethodID = @paymentMethodId');
        params.paymentMethodId = paymentMethodId!;
      }
    }
    
    // Payment-method drilldowns keep raw legs: collapse only the daily overview.
    const groupTransfers = !hasPaymentFilter && searchParams.get('groupInternalTransfers') === '1';
    const pairApply = groupTransfers ? applyInternalPaymentTransferSql() : '';
    if (groupTransfers) whereConditions.push("(internalTransfer.PeerCashMoveId IS NULL OR cm.inOut = N'out')");
    const whereClause = whereConditions.join(' AND ');
    
    // Get total count
    const countQuery = `
      SELECT COUNT(*) AS Total
      FROM [dbo].[TblCashMove] cm
      LEFT JOIN [dbo].[TblShiftMove] sm ON cm.ShiftMoveID = sm.ID
      ${pairApply}
      WHERE ${whereClause}
    `;
    
    const countRequest = db.request();
    countRequest.input('branchId', sql.Int, branch.branchId);
    Object.keys(params).forEach(key => {
      if (key === 'shiftMoveId' || key === 'userId' || key === 'paymentMethodId') {
        countRequest.input(key, sql.Int, params[key]);
      } else {
        countRequest.input(key, sql.Date, params[key]);
      }
    });
    
    const countResult = await countRequest.query(countQuery);
    const total = countResult.recordset[0].Total;
    const totalPages = Math.ceil(total / pageSize);
    
    // Get paginated movements
    const offset = (page - 1) * pageSize;
    
    const movementsQuery = `
      SELECT 
        cm.ID,
        cm.invID,
        cm.invType,
        cm.invDate,
        cm.invTime,
        cm.PaymentMethodID,
        COALESCE(NULLIF(LTRIM(RTRIM(pm.PaymentMethod)), N''), N'\u0637\u0631\u064a\u0642\u0629 \u062f\u0641\u0639 \u063a\u064a\u0631 \u0645\u062d\u062f\u062f\u0629') AS PaymentMethod,
        cm.inOut,
        cm.GrandTolal AS Amount,
        cm.ShiftMoveID,
        s.ShiftName,
        sm.UserID,
        u.UserName,
        cm.Notes,
        cat.CatName
        ${groupTransfers ? `, internalTransfer.PeerCashMoveId, internalTransfer.PeerPaymentMethodId,
          transferDestination.PaymentMethod AS DestinationMethodName,
          CASE WHEN internalTransfer.PeerCashMoveId IS NULL AND ${unverifiedInternalTransferCandidateSql()}
               THEN 1 ELSE 0 END AS UnverifiedInternalTransfer` : ''}
      FROM [dbo].[TblCashMove] cm
      LEFT JOIN [dbo].[TblPaymentMethods] pm ON cm.PaymentMethodID = pm.PaymentID
      LEFT JOIN [dbo].[TblShiftMove] sm ON cm.ShiftMoveID = sm.ID
      LEFT JOIN [dbo].[TblShift] s ON sm.ShiftID = s.ShiftID
      LEFT JOIN [dbo].[TblUser] u ON sm.UserID = u.UserID
      LEFT JOIN [dbo].[TblExpINCat] cat ON cm.ExpINID = cat.ExpINID
      ${pairApply}
      ${groupTransfers ? `LEFT JOIN dbo.TblPaymentMethods transferDestination
        ON transferDestination.PaymentID = internalTransfer.PeerPaymentMethodId
        AND transferDestination.TenantId = internalTransfer.PairTenantId` : ''}
      WHERE ${whereClause}
      ORDER BY cm.invDate DESC, cm.ID DESC
      OFFSET @offset ROWS
      FETCH NEXT @pageSize ROWS ONLY
    `;
    
    const movementsRequest = db.request();
    movementsRequest.input('branchId', sql.Int, branch.branchId);
    Object.keys(params).forEach(key => {
      if (key === 'shiftMoveId' || key === 'userId' || key === 'paymentMethodId') {
        movementsRequest.input(key, sql.Int, params[key]);
      } else {
        movementsRequest.input(key, sql.Date, params[key]);
      }
    });
    movementsRequest.input('offset', sql.Int, offset);
    movementsRequest.input('pageSize', sql.Int, pageSize);
    
    const movementsResult = await movementsRequest.query(movementsQuery);
    
    const movements: TreasuryMovement[] = movementsResult.recordset.map((row: any) => ({
      id: row.ID,
      invId: row.invID ?? null,
      invType: row.invType ?? null,
      invDate: row.invDate,
      invTime: row.invTime,
      paymentMethodId: row.PaymentMethodID ?? null,
      paymentMethodName: row.PaymentMethod ?? null,
      inOut: row.inOut,
      amount: row.Amount,
      shiftMoveId: row.ShiftMoveID,
      shiftName: row.ShiftName,
      userId: row.UserID,
      userName: row.UserName,
      notes: row.Notes,
      catName: row.CatName ?? null,
      ...(row.PeerCashMoveId != null ? { internalTransfer: {
        reference: row.ID,
        outgoingMovementId: row.ID,
        incomingMovementId: row.PeerCashMoveId,
        sourcePaymentMethodName: row.PaymentMethod ?? '#' + row.PaymentMethodID,
        destinationPaymentMethodName: row.DestinationMethodName ?? '#' + row.PeerPaymentMethodId,
      } } : {}),
      ...(row.UnverifiedInternalTransfer ? { unverifiedInternalTransfer: true } : {}),
    }));
    
    const response: TreasuryMovementsResponse = {
      movements,
      pagination: {
        page,
        pageSize,
        total,
        totalPages
      }
    };
    
    return NextResponse.json(response);
    
  } catch (error) {
    console.error('[api/treasury/movements] GET error:', error);
    return NextResponse.json(
      { 
        error: 'فشل تحميل حركات الخزنة',
        details: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    );
  }
}
