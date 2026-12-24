import { NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { getSession } from '@/lib/session';
import { authenticate, isAuthResult } from '@/lib/api-auth';
import { getActiveBranchContext } from '@/lib/branch/context';
import { getUserOpenShiftForBranch } from '@/lib/branch/shiftSession';
import { ensureStoreIncomeCategories } from '@/lib/services/storeIncomeService';
import {
  STORE_NON_REVENUE_CASH_IN_CATEGORY,
  STORE_OTHER_BUSINESS_INCOME_CATEGORY,
} from '@/lib/accounting/storeIncome';

// GET /api/incomes/meta — categories, payment methods, open shift (active branch)
export async function GET() {
  const auth = await authenticate();
  if (!isAuthResult(auth)) return auth;

  try {
    const session = await getSession();
    const db = await getPool();

    try {
      await ensureStoreIncomeCategories(auth.tenantId);
    } catch (ensureErr) {
      console.warn('[api/incomes/meta] store income categories ensure skipped:', ensureErr);
    }

    // Categories — active income categories only for new-entry form
    const catRes = await db.request()
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .query(`
      SELECT ExpINID, ExpINType, CatName
      FROM dbo.TblExpINCat
      WHERE TenantId = @tenantId
        AND CatName IS NOT NULL
        AND IsActive = 1
        AND ExpINType = N'\u0627\u064a\u0631\u0627\u062f\u0627\u062a'
      ORDER BY CatName ASC
    `);

    // Resolve clearing method ID (0 = not configured, never matches a real PaymentID)
    let clearingId = 0;
    try {
      const cfgRes = await db.request().query(
        `SELECT CAST(Value AS INT) AS v FROM [dbo].[TblSettingValues] WHERE Name = N'SplitClearingMethodID'`
      );
      if (cfgRes.recordset.length > 0) clearingId = cfgRes.recordset[0].v || 0;
    } catch { /* settings table may not exist yet */ }

    // Payment methods — exclude internal split-payment clearing account by ID
    const pmRes = await db.request()
      .input('clearingId', sql.Int, clearingId)
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .query(`
        SELECT PaymentID, PaymentMethod
        FROM dbo.TblPaymentMethods
        WHERE TenantId = @tenantId AND PaymentID <> @clearingId
        ORDER BY PaymentID ASC
      `);

    // Open shift for current user on the active branch only (no cross-branch fallback)
    let openShift = null;
    if (session) {
      const branchCtx = await getActiveBranchContext();
      if (branchCtx) {
        const shift = await getUserOpenShiftForBranch(session.UserID, branchCtx.branchId);
        if (shift) {
          openShift = {
            ShiftMoveID: shift.id,
            NewDay: shift.newDay,
            UserID: shift.userId,
            UserName: shift.userName,
            ShiftID: shift.shiftId,
            ShiftName: shift.shiftName,
            StartDate: shift.startDate,
            StartTime: shift.startTime,
            Status: shift.status,
          };
        }
      }
    }

    const allCategories = catRes.recordset as Array<{ ExpINID: number; ExpINType: string; CatName: string }>;
    // Canonical deduction offsets remain available for historical filters, never for manual entry.
    const historicalDeductionCategories = allCategories.filter(c => c.CatName.trim()==='معادلة');
    const categories = allCategories.filter(c => c.CatName.trim()!=='معادلة');
    const storeIncomeCategories = {
      other_business_income:
        categories.find((c) => c.CatName === STORE_OTHER_BUSINESS_INCOME_CATEGORY) ?? null,
      non_revenue_cash_in:
        categories.find((c) => c.CatName === STORE_NON_REVENUE_CASH_IN_CATEGORY) ?? null,
    };

    return NextResponse.json({
      categories,
      historicalDeductionCategories,
      paymentMethods: pmRes.recordset,
      openShift,
      storeIncomeCategories,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/incomes/meta] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
