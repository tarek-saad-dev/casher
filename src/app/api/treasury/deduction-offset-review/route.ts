import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { getPool, sql } from '@/lib/db';
import { appendTreasuryCashMoveFilters } from '@/lib/services/treasuryCashMoveFilters';
import { deductionOffsetReviewSql } from '@/lib/treasury/deductionOffsetReviewSql';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';

const json = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});
const date = (value: string | null): value is string => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
};
const id = (value: string | null) => value === null ? null :
  /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647 ? Number(value) : NaN;

export async function GET(request: NextRequest) {
  try {
    const auth = await requirePageAccess('/treasury/daily');
    if (!isAuthResult(auth)) return auth;
    if (!auth.isSuperAdmin && !auth.roles.some(role => ['admin', 'manager', 'accountant'].includes(role))) {
      return json({ error: 'غير مصرح بمراجعة تسويات الخزنة.' }, 403);
    }
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;
    if (!branch.canViewReports) return json({ error: 'غير مصرح بعرض تقارير الفرع.' }, 403);
    const query = request.nextUrl.searchParams;
    if (id(query.get('expectedBranchId')) !== branch.branchId) return json({ error: 'الفرع اتغير. أعد فتح التقرير.' }, 409);
    const from = query.get('dateFrom'), to = query.get('dateTo'), businessDay = query.get('newDay');
    const shiftMoveId = id(query.get('shiftMoveId')), userId = id(query.get('userId'));
    const businessDayOnly = from === null && to === null && date(businessDay);
    const validRange = date(from) && date(to) && from <= to && (Date.parse(to) - Date.parse(from)) / 86400000 < 62;
    if ((!validRange && !businessDayOnly) || (businessDay !== null && !date(businessDay)) || Number.isNaN(shiftMoveId) || Number.isNaN(userId)) {
      return json({ error: 'اختار فترة صحيحة لا تزيد عن ٦٢ يوم.' }, 400);
    }
    const db = await getPool();
    const tenantId = await tenantIdForBranchContext(branch, db);
    const filters = ['cm.BranchID = @branchId'];
    const args: Record<string, string | number> = {};
    appendTreasuryCashMoveFilters(filters, args, { dateFrom: from, dateTo: to, newDay: businessDay, shiftMoveId, userId });
    const command = db.request().input('branchId', sql.Int, branch.branchId).input('tenantId', sql.UniqueIdentifier, tenantId);
    for (const [name, value] of Object.entries(args)) {
      command.input(name, name === 'shiftMoveId' || name === 'userId' ? sql.Int : sql.Date, value);
    }
    const result = await command.query(deductionOffsetReviewSql(filters.join(' AND ')));
    const amounts = result.recordset[0];
    return json({
      branchId: branch.branchId, reviewCount: Number(amounts.reviewCount), reviewAmount: Number(amounts.reviewAmount),
      uniqueCandidateCount: Number(amounts.uniqueCandidateCount), ambiguousCount: Number(amounts.ambiguousCount),
      withoutCandidateCount: Number(amounts.withoutCandidateCount),
    });
  } catch {
    return json({ error: 'تعذر تحميل مراجعة تسويات الخزنة.' }, 500);
  }
}
