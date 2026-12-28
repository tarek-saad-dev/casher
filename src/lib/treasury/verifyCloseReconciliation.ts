import 'server-only';
import { sql } from '@/lib/db';
import type { ConnectionPool, Transaction } from 'mssql';
import { CLEARING_METHOD_NAME } from '@/lib/clearingMethod';
import type { PaymentMethodBreakdown } from '@/lib/types/treasury';

export type CloseReconSubmission = { paymentMethodId: number | null; systemAmount: number; countedAmount: number; notes?: string };
export type VerifiedCloseRecon = { paymentMethodId: number; systemAmount: number; countedAmount: number; notes?: string };
export type CloseReconciliationMethod=Pick<PaymentMethodBreakdown,'paymentMethodId'|'paymentMethodKey'|'paymentMethodName'|'inflow'|'outflow'|'net'|'transactionCount'|'percentageOfTotal'>;
export type CloseReconciliationScope = { branchId: number; dayId: number; dayDate: string | Date; shiftMoveId?: number };

function fail(message: string, statusCode: number): never {
  throw Object.assign(new Error(message), { statusCode });
}

function cents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.round(value * 100);
  return Number.isSafeInteger(n) && Math.abs(value * 100 - n) <= 1e-6 ? n : null;
}

/** Physical till flows, not the live-effective sales/income view. Retain both
 * the original receipt and its signed negative reversal at their actual shift.
 * The same two rows cancel at day level where applicable. The close caller
 * holds the exact day→shift locks and requests HOLDLOCK over matching movements.
 * A read-only preview deliberately uses the same scope and signed arithmetic. */
async function readCloseReconciliationSnapshot(
  connection: Transaction | ConnectionPool,
  scope: CloseReconciliationScope,
  locked: boolean,
): Promise<{permitted: Map<number,string>; actual: Map<number,number>; paymentMethods: CloseReconciliationMethod[]}> {
  const hint = locked ? 'WITH (HOLDLOCK)' : '';
  const branch = await connection.request()
    .input('branchId', sql.Int, scope.branchId)
    .query(`SELECT TenantId FROM dbo.Location ${hint} WHERE LegacyBranchId=@branchId`);
  if (branch.recordset.length !== 1 || !branch.recordset[0].TenantId) fail('تعذر تحديد منشأة الفرع للتسوية', 409);
  const paymentMethods = await connection.request()
    .input('tenantId', sql.UniqueIdentifier, branch.recordset[0].TenantId)
    .query(`SELECT PaymentID,PaymentMethod FROM dbo.TblPaymentMethods ${hint} WHERE TenantId=@tenantId`);
  // Virtual split clearing is not money counted by a cashier. Preserve its
  // zero net allocation pairs, but stop reconciliation if any residual remains.
  const clearing=await connection.request().query(`SELECT Value FROM dbo.TblSettingValues ${hint} WHERE Name=N'SplitClearingMethodID'`);
  const virtual=new Set<number>();
  for(const row of clearing.recordset){
    const n=Number(row.Value);
    if(row.Value==null||!Number.isSafeInteger(n)||n<1||n>2147483647)fail('تعذر إثبات حساب تسوية الدفع المختلط',409);
    virtual.add(n);
  }
  const permitted = new Map<number,string>();
  const seenMethods=new Set<number>();
  for (const p of paymentMethods.recordset) {
    const id=Number(p.PaymentID);
    if (!Number.isSafeInteger(id) || id<=0 || seenMethods.has(id)) fail('تعذر إثبات طرق الدفع للفرع',409);
    seenMethods.add(id);
    const name=String(p.PaymentMethod??'').trim();
    if(name===CLEARING_METHOD_NAME)virtual.add(id);
    if(!virtual.has(id))permitted.set(id,name||'طريقة دفع غير محددة');
  }
  const request = connection.request().input('branchId', sql.Int, scope.branchId)
    .input('dayId', sql.Int, scope.dayId).input('dayDate', sql.Date, scope.dayDate);
  if (scope.shiftMoveId !== undefined) request.input('shiftMoveId', sql.Int, scope.shiftMoveId);
  const population = scope.shiftMoveId === undefined
    ? `(cm.BusinessDayID=@dayId OR (cm.BusinessDayID IS NULL AND sm.NewDay=@dayDate AND sm.BranchID=@branchId))`
    : `cm.ShiftMoveID=@shiftMoveId`;
  const rows = await request.query(`
    SELECT cm.PaymentMethodID AS PaymentID,
      SUM(CASE WHEN cm.inOut=N'in' THEN cm.GrandTolal ELSE 0 END) AS Inflow,
      SUM(CASE WHEN cm.inOut=N'out' THEN cm.GrandTolal ELSE 0 END) AS Outflow,
      COUNT(*) AS TransactionCount,
      SUM(CASE WHEN ISNULL(cm.inOut,N'') NOT IN(N'in',N'out') OR cm.GrandTolal IS NULL
            OR (cm.BusinessDayID IS NOT NULL AND cm.BusinessDayID<>@dayId)
            OR (cm.ShiftMoveID IS NOT NULL AND (sm.ID IS NULL OR sm.BranchID IS NULL OR sm.BranchID<>@branchId
                OR (sm.BusinessDayID IS NOT NULL AND sm.BusinessDayID<>@dayId))) THEN 1 ELSE 0 END) AS InvalidCount,
      SUM(CASE WHEN ISNULL(cm.GrandTolal,0)<>0 THEN 1 ELSE 0 END) AS NonzeroCount
    FROM dbo.TblCashMove cm ${hint}
    LEFT JOIN dbo.TblShiftMove sm ON sm.ID=cm.ShiftMoveID
    WHERE cm.BranchID=@branchId
      AND ${population}
    GROUP BY cm.PaymentMethodID
    ORDER BY cm.PaymentMethodID
  `);
  const actual = new Map<number, number>();
  const methods: CloseReconciliationMethod[] = [];
  for (const row of rows.recordset) {
    if (Number(row.InvalidCount)>0) fail('توجد حركة خزنة غير صالحة في نطاق التقفيل — راجع الحركة أولاً',409);
    const inflow=cents(Number(row.Inflow??0)),outflow=cents(Number(row.Outflow??0));
    if (inflow===null||outflow===null||!Number.isSafeInteger(inflow-outflow)) fail('تعذر إثبات قيمة طريقة الدفع',409);
    const amount=inflow-outflow, id=row.PaymentID==null?null:Number(row.PaymentID);
    if(id!==null&&virtual.has(id)){
      if(amount!==0)fail('حساب تسوية الدفع المختلط غير متوازن — راجع تسوياته قبل التقفيل',409);
      continue;
    }
    if (id===null||!permitted.has(id)) {
      if (Number(row.NonzeroCount)>0) fail('توجد حركة غير منسوبة لطريقة دفع صحيحة — راجع الخزنة قبل التقفيل',409);
      continue;
    }
    actual.set(id,amount);
    methods.push({paymentMethodId:id,paymentMethodKey:String(id),paymentMethodName:permitted.get(id)!,inflow:inflow/100,outflow:outflow/100,net:amount/100,
      transactionCount:Number(row.TransactionCount),percentageOfTotal:0});
  }
  const total=methods.reduce((sum,x)=>sum+x.net,0);
  for(const method of methods) method.percentageOfTotal=total===0?0:method.net/total*100;
  return {permitted,actual,paymentMethods:methods};
}

export async function previewCloseReconciliations(pool:ConnectionPool,scope:CloseReconciliationScope):Promise<CloseReconciliationMethod[]>{
  return (await readCloseReconciliationSnapshot(pool,scope,false)).paymentMethods;
}

export async function verifyCloseReconciliations(
  tx: Transaction,
  scope: CloseReconciliationScope,
  submitted: readonly CloseReconSubmission[],
): Promise<VerifiedCloseRecon[]> {
  if (!Array.isArray(submitted)) fail('بيانات التسوية غير مكتملة', 400);
  const {permitted,actual}=await readCloseReconciliationSnapshot(tx,scope,true);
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
