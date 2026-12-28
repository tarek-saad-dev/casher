import 'server-only';
import { sql } from '@/lib/db';
import type { Transaction } from 'mssql';
import { liveCashMovePredicate } from '@/lib/treasury/liveCashMoveSql';

export type CloseReconSubmission = { paymentMethodId: number | null; systemAmount: number; countedAmount: number; notes?: string };
export type VerifiedCloseRecon = { paymentMethodId: number; systemAmount: number; countedAmount: number; notes?: string };

function fail(message: string, statusCode: number): never {
  throw Object.assign(new Error(message), { statusCode });
}

function cents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.round(value * 100);
  return Number.isSafeInteger(n) && Math.abs(value * 100 - n) <= 1e-6 ? n : null;
}

/** Same active branch/date and exact shift population used by the displayed
 * daily-summary payment-method net. Caller locks the exact day then shift
 * before reading this authoritative snapshot. HOLDLOCK also protects against
 * late matching legacy cash rows that do not acquire the operational lock. */
export async function verifyCloseReconciliations(
  tx: Transaction,
  scope: { branchId: number; dayId: number; dayDate: string | Date; shiftMoveId?: number },
  submitted: readonly CloseReconSubmission[],
): Promise<VerifiedCloseRecon[]> {
  if (!Array.isArray(submitted)) fail('بيانات التسوية غير مكتملة', 400);
  const branch = await new sql.Request(tx)
    .input('branchId', sql.Int, scope.branchId)
    .query(`SELECT TenantId FROM dbo.Location WITH (HOLDLOCK) WHERE LegacyBranchId=@branchId`);
  if (branch.recordset.length !== 1 || !branch.recordset[0].TenantId) fail('تعذر تحديد منشأة الفرع للتسوية', 409);
  const paymentMethods = await new sql.Request(tx)
    .input('tenantId', sql.UniqueIdentifier, branch.recordset[0].TenantId)
    .query(`SELECT PaymentID FROM dbo.TblPaymentMethods WITH (HOLDLOCK) WHERE TenantId=@tenantId`);
  const permitted = new Set<number>(paymentMethods.recordset.map((r: {PaymentID: number}) => Number(r.PaymentID)));
  const request = new sql.Request(tx).input('branchId', sql.Int, scope.branchId)
    .input('dayId', sql.Int, scope.dayId).input('dayDate', sql.Date, scope.dayDate);
  if (scope.shiftMoveId !== undefined) request.input('shiftMoveId', sql.Int, scope.shiftMoveId);
  const population = scope.shiftMoveId === undefined
    ? `(cm.BusinessDayID=@dayId OR (cm.BusinessDayID IS NULL AND sm.NewDay=@dayDate AND sm.BranchID=@branchId))`
    : `sm.ID=@shiftMoveId`;
  const rows = await request.query(`
    SELECT cm.PaymentMethodID AS PaymentID,
      SUM(CASE WHEN cm.inOut=N'in' THEN cm.GrandTolal WHEN cm.inOut=N'out' THEN -cm.GrandTolal ELSE 0 END) AS Net
    FROM dbo.TblCashMove cm WITH (HOLDLOCK)
    LEFT JOIN dbo.TblShiftMove sm ON sm.ID=cm.ShiftMoveID
    WHERE cm.BranchID=@branchId AND (sm.ID IS NULL OR sm.BranchID=@branchId)
      AND ${population} AND ${liveCashMovePredicate('cm')}
    GROUP BY cm.PaymentMethodID
  `);
  const actual = new Map<number, number>();
  for (const row of rows.recordset) {
    const amount = cents(Number(row.Net ?? 0));
    const id = row.PaymentID == null ? null : Number(row.PaymentID);
    if (amount === null) fail('تعذر إثبات قيمة طريقة الدفع', 409);
    if (id === null || !permitted.has(id)) {
      if (amount !== 0) fail('توجد حركة غير منسوبة لطريقة دفع صحيحة — راجع الخزنة قبل التقفيل', 409);
      continue;
    }
    actual.set(id, amount);
  }

  const seen = new Set<number>();
  const verified: VerifiedCloseRecon[] = [];
  for (const recon of submitted) {
    if (!recon || !Number.isSafeInteger(recon.paymentMethodId) || !permitted.has(recon.paymentMethodId!)) {
      fail('طريقة دفع غير صالحة للتسوية', 400);
    }
    const id = recon.paymentMethodId!;
    if (seen.has(id)) fail('طريقة الدفع مكررة في التسوية', 400);
    seen.add(id);
    const shown = cents(recon.systemAmount), counted = cents(recon.countedAmount);
    if (shown === null || counted === null) fail('يجب إدخال مبالغ صحيحة بالجنيه والقرش', 400);
    const authoritative = actual.get(id) ?? 0;
    if (shown !== authoritative) fail('تغير رصيد الخزنة — حدّث الملخص ثم أعد التقفيل', 409);
    verified.push({paymentMethodId:id,systemAmount:authoritative/100,countedAmount:counted/100,notes:recon.notes});
  }
  for (const [id, amount] of actual) {
    if (amount !== 0 && !seen.has(id)) fail('بعض طرق الدفع ذات الرصيد لم تدخل في التسوية — حدّث الملخص', 409);
  }
  return verified;
}
