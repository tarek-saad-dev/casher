import 'server-only';
import type {ConnectionPool} from 'mssql';
import {UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE} from '@/lib/reports/unifiedEmployeeExpenseDraftPolicy';

import { getPool, sql, allocateInvID } from '@/lib/db';
import { isEmployeeLedgerDualWriteEnabled } from '@/lib/employeeLedgerConfig';
import { getCairoInvTimeDotStr } from '@/lib/businessDate';
import { roundMoney } from '@/lib/reportMonthUtils';
import {
  getEmployeeBranchBalance,
  getEmployeeMonthlyBranchBalance,
  validateLedgerMonth,
} from '@/lib/services/employeeLedgerService';
import {
  assertValidSettlementAmount,
  assertCashSettlementCapacity, settlementCents,
  computeMaxSettlementAmount,
  findSettleablePairs,
  projectBalancesAfterSettlement,
  type BranchBalanceSnapshot,
  type SettlementPair,
} from '@/lib/hr/interBranchSettlementMath';
import { listActiveBranches } from '@/lib/branch/repository';
import { resolveLegacyBranchTenantId, requireMasterDataTenantId } from '@/platform/masterData/tenantScope';
import { lockOpenBusinessDay } from '@/modules/operations/infra/businessDayLock';

export const EMP_LEDGER_REASON_SETTLEMENT = 'settlement' as const;
export const EMP_LEDGER_REF_TYPE_BRANCH_SETTLEMENT = 'EmpBranchSettlement' as const;
export const EMP_LEDGER_REF_TYPE_BRANCH_SETTLEMENT_SOURCE='EmpBranchSettlement:source' as const;
export const EMP_LEDGER_REF_TYPE_BRANCH_SETTLEMENT_DEST='EmpBranchSettlement:dest' as const;

export const SETTLEMENT_CASH_EXPENSE_CAT = 'تحويل تسوية مستحقات موظف';
export const SETTLEMENT_CASH_INCOME_CAT = 'تحويل تسوية مستحقات موظف';

export type SettlementType = 'cash_transfer' | 'ledger_only';

/** Matches employeeLedgerService transaction arg (avoids sql namespace typing issues). */
type LedgerTransaction = NonNullable<Parameters<typeof getEmployeeBranchBalance>[2]>;

export class EmployeeLedgerInterBranchSettlementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmployeeLedgerInterBranchSettlementError';
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Exact, linked, same-kind pair proof. Header owns the two legs; neither mixed
 * legacy/typed references nor additional active reference rows are accepted.
 * RefID identifies the settlement (including each reversal's own header ID).
 * Existing global or branch-scoped active-reference index is never weakened. */
async function assertLinkedSettlementPair(connection: LedgerTransaction | ConnectionPool, settlementId: number, tenantId: string): Promise<void> {
  // Request's overloaded constructor cannot take an undifferentiated pool/transaction union.
  const request = connection instanceof sql.Transaction ? new sql.Request(connection) : connection.request();
  const result = await request.input('id', sql.BigInt, settlementId).input('tenant', sql.UniqueIdentifier, tenantId).query(`
    SELECT h.SettlementID AS linkedSettlementId
    FROM dbo.TblEmpBranchSettlement h WITH (UPDLOCK,HOLDLOCK)
    JOIN dbo.TblCashMove a WITH (UPDLOCK,HOLDLOCK) ON a.ID=h.SourceCashMoveID AND a.BranchID=h.SourceBranchID AND a.EmpID=h.EmpID AND a.inOut=N'out' AND a.invType=N'مصروفات' AND a.GrandTolal=h.Amount
    JOIN dbo.TblCashMove b WITH (UPDLOCK,HOLDLOCK) ON b.ID=h.DestCashMoveID AND b.BranchID=h.DestBranchID AND b.EmpID=h.EmpID AND b.inOut=N'in' AND b.invType=N'ايرادات' AND b.GrandTolal=h.Amount AND a.PaymentMethodID=b.PaymentMethodID
    JOIN dbo.TblEmp e WITH (HOLDLOCK) ON e.EmpID=h.EmpID AND e.TenantId=@tenant
    JOIN dbo.Location src WITH (HOLDLOCK) ON src.LegacyBranchId=h.SourceBranchID AND src.TenantId=@tenant
    JOIN dbo.Location dst WITH (HOLDLOCK) ON dst.LegacyBranchId=h.DestBranchID AND dst.TenantId=@tenant
    JOIN dbo.TblExpINCat ac WITH (HOLDLOCK) ON ac.ExpINID=a.ExpINID AND ac.TenantId=@tenant AND ac.ExpINType=N'مصروفات'
    JOIN dbo.TblExpINCat bc WITH (HOLDLOCK) ON bc.ExpINID=b.ExpINID AND bc.TenantId=@tenant AND bc.ExpINType=N'ايرادات'
    JOIN dbo.TblPaymentMethods pm WITH (HOLDLOCK) ON pm.PaymentID=a.PaymentMethodID AND pm.TenantId=@tenant
    JOIN dbo.TblEmpLedgerEntry l WITH (UPDLOCK,HOLDLOCK) ON l.ID=h.SourceLedgerEntryID AND l.EmpID=h.EmpID AND l.BranchID=h.SourceBranchID AND l.CashMoveID=a.ID AND l.RefID=h.SettlementID
      AND l.EntryReason=N'settlement' AND l.EntryDirection=N'debit' AND l.Amount=h.Amount AND l.IsVoided=0 AND l.EntryDate=h.SettlementDate
    JOIN dbo.TblEmpLedgerEntry r WITH (UPDLOCK,HOLDLOCK) ON r.ID=h.DestLedgerEntryID AND r.EmpID=h.EmpID AND r.BranchID=h.DestBranchID AND r.CashMoveID=b.ID AND r.RefID=h.SettlementID
      AND r.EntryReason=N'settlement' AND r.EntryDirection=N'credit' AND r.Amount=h.Amount AND r.IsVoided=0 AND r.EntryDate=h.SettlementDate AND r.PayrollMonth=l.PayrollMonth
    WHERE h.SettlementID=@id AND h.IsVoided=0 AND h.SettlementType=N'cash_transfer' AND h.SourceBranchID<>h.DestBranchID AND h.Amount>0
      AND NOT EXISTS(SELECT 1 FROM dbo.TblSettingValues WITH (HOLDLOCK) WHERE Name=N'SplitClearingMethodID'
        AND (TRY_CONVERT(int,Value)=a.PaymentMethodID OR TRY_CONVERT(int,Value) IS NULL))
      AND ISNULL(a.IsReversed,0)=0 AND ISNULL(b.IsReversed,0)=0 AND a.ReversalOfCashMoveId IS NULL AND b.ReversalOfCashMoveId IS NULL
      AND CONVERT(date,a.invDate)=h.SettlementDate AND CONVERT(date,b.invDate)=h.SettlementDate
      AND a.BusinessDayID=h.SourceBusinessDayID AND b.BusinessDayID=h.DestBusinessDayID
      AND ((l.RefType=N'EmpBranchSettlement:source' AND r.RefType=N'EmpBranchSettlement:dest') OR
           (l.RefType=N'EmpBranchSettlement' AND r.RefType=N'EmpBranchSettlement'))
      AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry sourceLink WITH (UPDLOCK,HOLDLOCK)
           WHERE sourceLink.CashMoveID=a.ID AND ISNULL(sourceLink.IsVoided,0)=0)
      AND 1 = (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry destLink WITH (UPDLOCK,HOLDLOCK)
           WHERE destLink.CashMoveID=b.ID AND ISNULL(destLink.IsVoided,0)=0)
      AND (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry x WITH (UPDLOCK,HOLDLOCK)
           WHERE x.RefID=h.SettlementID AND x.EntryReason=N'settlement' AND x.IsVoided=0
             AND x.RefType IN(N'EmpBranchSettlement',N'EmpBranchSettlement:source',N'EmpBranchSettlement:dest'))=2
  `);
  if (result.recordset.length !== 1) throw new EmployeeLedgerInterBranchSettlementError('الحركات الأربع غير مثبتة');
}

export function buildSettlementLedgerNote(args: {
  settlementId: number;
  counterpartBranchCode: string;
  direction: 'source' | 'dest';
  settlementType: SettlementType;
}): string {
  const kind =
    args.settlementType === 'cash_transfer' ? 'تحويل نقدي' : 'تسوية دفترية';
  if (args.direction === 'source') {
    return `تسوية بين الفروع #${args.settlementId} — خصم من هذا الفرع لصالح ${args.counterpartBranchCode} (${kind})`;
  }
  return `تسوية بين الفروع #${args.settlementId} — إضافة لهذا الفرع من ${args.counterpartBranchCode} (${kind})`;
}

async function ensureSettlementCashCategories(
  transaction: LedgerTransaction,
  tenantId: string,
): Promise<{ expenseExpInId: number; incomeExpInId: number }> {
  const expFind = await new sql.Request(transaction)
    .input('name', sql.NVarChar(200), SETTLEMENT_CASH_EXPENSE_CAT)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .query(`
      SELECT TOP 1 ExpINID FROM dbo.TblExpINCat
      WHERE TenantId = @tenantId AND CatName = @name AND ExpINType = N'مصروفات'
    `);
  let expenseExpInId = Number(expFind.recordset[0]?.ExpINID ?? 0);
  if (!expenseExpInId) {
    const ins = await new sql.Request(transaction)
      .input('name', sql.NVarChar(200), SETTLEMENT_CASH_EXPENSE_CAT)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .query(`
        INSERT INTO dbo.TblExpINCat (TenantId, CatName, ExpINType)
        OUTPUT INSERTED.ExpINID
        VALUES (@tenantId, @name, N'مصروفات')
      `);
    expenseExpInId = Number(ins.recordset[0].ExpINID);
  }

  const incFind = await new sql.Request(transaction)
    .input('name', sql.NVarChar(200), SETTLEMENT_CASH_INCOME_CAT)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .query(`
      SELECT TOP 1 ExpINID FROM dbo.TblExpINCat
      WHERE TenantId = @tenantId AND CatName = @name AND ExpINType = N'ايرادات'
    `);
  let incomeExpInId = Number(incFind.recordset[0]?.ExpINID ?? 0);
  if (!incomeExpInId) {
    const ins = await new sql.Request(transaction)
      .input('name', sql.NVarChar(200), SETTLEMENT_CASH_INCOME_CAT)
      .input('tenantId', sql.UniqueIdentifier, tenantId)
      .query(`
        INSERT INTO dbo.TblExpINCat (TenantId, CatName, ExpINType)
        OUTPUT INSERTED.ExpINID
        VALUES (@tenantId, @name, N'ايرادات')
      `);
    incomeExpInId = Number(ins.recordset[0].ExpINID);
  }

  return { expenseExpInId, incomeExpInId };
}

/**
 * Branch nets for settlement MUST match employee-ledger month scope
 * (PayrollMonth / EntryDate month), not lifetime all-time balances.
 */
export async function loadEmployeeBranchBalanceSnapshots(
  empId: number,
  payrollMonth: string,
  transaction?: LedgerTransaction,
  authorizedBranchIds: number[] = [],
): Promise<BranchBalanceSnapshot[]> {
  const monthError = validateLedgerMonth(payrollMonth);
  if (monthError) {
    throw new EmployeeLedgerInterBranchSettlementError(monthError);
  }

  const branches = await listActiveBranches();
  const list = branches.filter(b=>authorizedBranchIds.includes(b.branchId)&&b.lifecycleStatus!=='SETUP');

  const out: BranchBalanceSnapshot[] = [];
  for (const b of list) {
    const balance = await getEmployeeMonthlyBranchBalance(
      empId,
      b.branchId,
      payrollMonth,
      transaction,
    );
    out.push({
      branchId: b.branchId,
      branchCode: b.branchCode,
      branchName: b.branchName,
      balance,
    });
  }
  return out;
}

export async function previewInterBranchSettlement(params: {
  empId: number;
  tenantId?: string;
  authorizedBranchIds?: number[];
  payrollMonth: string;
  sourceBranchId?: number | null;
  destBranchId?: number | null;
}): Promise<{
  empId: number;
  empName: string;
  payrollMonth: string;
  branches: BranchBalanceSnapshot[];
  pairs: SettlementPair[];
  selected: null | {
    source: BranchBalanceSnapshot;
    dest: BranchBalanceSnapshot;
    maxAmount: number;
    suggestedAmount: number;
    projection: ReturnType<typeof projectBalancesAfterSettlement>;
  };
}> {
  if (!params.empId || params.empId <= 0) {
    throw new EmployeeLedgerInterBranchSettlementError('يجب اختيار الموظف');
  }
  const monthError = validateLedgerMonth(params.payrollMonth);
  if (monthError) {
    throw new EmployeeLedgerInterBranchSettlementError(monthError);
  }

  const db = await getPool();
  const emp = await db
    .request()
     .input('empId', sql.Int, params.empId)
    .input('tenantId',sql.UniqueIdentifier,requireMasterDataTenantId(params.tenantId,'employee settlement preview'))
    .query(`
      SELECT EmpID, EmpName FROM dbo.TblEmp
      WHERE EmpID = @empId AND TenantId=@tenantId AND ISNULL(isActive, 1) = 1
    `);
  if (!emp.recordset[0]) {
    throw new EmployeeLedgerInterBranchSettlementError('الموظف غير موجود أو غير نشط');
  }

  const branches = await loadEmployeeBranchBalanceSnapshots(
    params.empId,
    params.payrollMonth, undefined, params.authorizedBranchIds ?? [],
  );
  const pairs = findSettleablePairs(branches);

  let selected: null | {
    source: BranchBalanceSnapshot;
    dest: BranchBalanceSnapshot;
    maxAmount: number;
    suggestedAmount: number;
    projection: ReturnType<typeof projectBalancesAfterSettlement>;
  } = null;

  if (params.sourceBranchId && params.destBranchId) {
    const source = branches.find((b) => b.branchId === params.sourceBranchId);
    const dest = branches.find((b) => b.branchId === params.destBranchId);
    if (!source || !dest) {
      throw new EmployeeLedgerInterBranchSettlementError('فرع المصدر أو الوجهة غير متاح');
    }
    const maxAmount = computeMaxSettlementAmount(source.balance, dest.balance);
    selected = {
      source,
      dest,
      maxAmount,
      suggestedAmount: maxAmount,
      projection: projectBalancesAfterSettlement({
        sourceBalance: source.balance,
        destBalance: dest.balance,
        amount: maxAmount,
      }),
    };
  } else if (pairs[0]) {
    const top = pairs[0];
    selected = {
      source: top.source,
      dest: top.dest,
      maxAmount: top.maxAmount,
      suggestedAmount: top.maxAmount,
      projection: projectBalancesAfterSettlement({
        sourceBalance: top.source.balance,
        destBalance: top.dest.balance,
        amount: top.maxAmount,
      }),
    };
  }

  return {
    empId: params.empId,
    empName: String(emp.recordset[0].EmpName),
    payrollMonth: params.payrollMonth,
    branches,
    pairs,
    selected,
  };
}

export async function executeInterBranchSettlement(params: {
  empId: number;
  tenantId?:string;
  cashConfirmed?:boolean;
  sourceBranchId: number;
  destBranchId: number;
  amount: number;
  settlementDate: string;
  /** Same payroll month as employee-ledger UI (YYYY-MM). */
  payrollMonth: string;
  settlementType: SettlementType;
  paymentMethodId?: number | null;
  sourceBusinessDayId: number;
  destBusinessDayId: number;
  notes?: string | null;
  idempotencyKey?: string | null;
  createdByUserId: number;
}, externalTransaction?:LedgerTransaction, unifiedEvidenceHandled=false): Promise<{
  success: true;
  settlementId: number;
  amount: number;
  settlementType: SettlementType;
  payrollMonth: string;
  sourceBranchId: number;
  destBranchId: number;
  sourceCashMoveId: number | null;
  destCashMoveId: number | null;
  sourceLedgerEntryId: number;
  destLedgerEntryId: number;
  sourceBalanceAfter: number;
  destBalanceAfter: number;
  totalBefore: number;
  totalAfter: number;
  idempotentReplay?: boolean;
}> {
  if (!isEmployeeLedgerDualWriteEnabled()) {
    throw new EmployeeLedgerInterBranchSettlementError(
      'تسوية بين الفروع تتطلب تفعيل EMP_LEDGER_DUAL_WRITE_ENABLED=true',
    );
  }
  if (!DATE_RE.test(params.settlementDate)) {
    throw new EmployeeLedgerInterBranchSettlementError('تاريخ التسوية غير صالح');
  }
  const monthError = validateLedgerMonth(params.payrollMonth);
  if (monthError) {
    throw new EmployeeLedgerInterBranchSettlementError(monthError);
  }
  if (params.sourceBranchId === params.destBranchId) {
    throw new EmployeeLedgerInterBranchSettlementError('لا يمكن التسوية مع نفس الفرع');
  }
  if(params.settlementType!=='cash_transfer'||params.cashConfirmed!==true) throw new EmployeeLedgerInterBranchSettlementError('يجب تأكيد النقل النقدي الفعلي');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.idempotencyKey??'')) throw new EmployeeLedgerInterBranchSettlementError('معرف عملية صالح مطلوب');
  if(params.settlementDate.slice(0,7)!==params.payrollMonth) throw new EmployeeLedgerInterBranchSettlementError('التسوية النقدية في شهر العمل فقط');
  if (params.settlementType === 'cash_transfer') {
    if (!Number.isSafeInteger(params.paymentMethodId) || !params.paymentMethodId || params.paymentMethodId <= 0) {
      throw new EmployeeLedgerInterBranchSettlementError(
        'تحويل النقدية يتطلب اختيار طريقة الدفع',
      );
    }
  }

  const amount = settlementCents(params.amount)/100;
  if (!(amount > 0)) {
    throw new EmployeeLedgerInterBranchSettlementError('مبلغ التسوية يجب أن يكون أكبر من صفر');
  }

  const db = await getPool();
  const tenant = requireMasterDataTenantId(params.tenantId,'employee settlement');
  for(const branchId of [params.sourceBranchId,params.destBranchId]) if(await resolveLegacyBranchTenantId(branchId,externalTransaction??db)!==tenant) throw new EmployeeLedgerInterBranchSettlementError('نطاق الفرع غير متاح');
  const empCheck=await (externalTransaction?new sql.Request(externalTransaction):db.request()).input('emp',sql.Int,params.empId).input('tenant',sql.UniqueIdentifier,tenant).query("SELECT EmpID FROM dbo.TblEmp WHERE EmpID=@emp AND TenantId=@tenant AND ISNULL(isActive,1)=1");
  if(empCheck.recordset.length!==1) throw new EmployeeLedgerInterBranchSettlementError('الموظف غير متاح');

  const transaction = externalTransaction??new sql.Transaction(db);
  if(!externalTransaction)await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
  if (params.idempotencyKey) {
    const existing = await new sql.Request(transaction)
      .input('key', sql.NVarChar(80), params.idempotencyKey.trim())
      .query(`
        SELECT TOP 1 s.SettlementID, s.Amount, s.SettlementType, s.EmpID, s.CreatedByUserID,
               CONVERT(varchar(10),s.SettlementDate,23) AS SettlementDate,
               s.SourceBranchID, s.DestBranchID, s.Notes,
               s.SourceCashMoveID, s.DestCashMoveID,
               s.SourceLedgerEntryID, s.DestLedgerEntryID, s.IsVoided,
               src.PaymentMethodID AS SourceMethod, dst.PaymentMethodID AS DestMethod,
               ledger.PayrollMonth AS PayrollMonth
        FROM dbo.TblEmpBranchSettlement s WITH (UPDLOCK,HOLDLOCK)
        LEFT JOIN dbo.TblCashMove src ON src.ID=s.SourceCashMoveID AND src.BranchID=s.SourceBranchID
        LEFT JOIN dbo.TblCashMove dst ON dst.ID=s.DestCashMoveID AND dst.BranchID=s.DestBranchID
        LEFT JOIN dbo.TblEmpLedgerEntry ledger ON ledger.ID=s.SourceLedgerEntryID AND ledger.EmpID=s.EmpID AND ledger.BranchID=s.SourceBranchID
        WHERE s.IdempotencyKey = @key
      `);
    const row = existing.recordset[0] as
      | {
          SettlementID: number;
          Amount: number;
          SettlementType: SettlementType;
          SourceBranchID: number;
          DestBranchID: number;
          SourceCashMoveID: number | null;
          DestCashMoveID: number | null;
          SourceLedgerEntryID: number;
          DestLedgerEntryID: number;
          IsVoided: boolean;
        }
      | undefined;
    if(row) {
      const evidence=row as unknown as Record<string,unknown>;
      if(row.IsVoided||Number(evidence.EmpID)!==params.empId||Number(evidence.CreatedByUserID)!==params.createdByUserId||
        Number(row.SourceBranchID)!==params.sourceBranchId||Number(row.DestBranchID)!==params.destBranchId||
        row.SettlementType!=='cash_transfer'||Number(row.Amount)!==amount||
        evidence.SettlementDate!==params.settlementDate||evidence.PayrollMonth!==params.payrollMonth||
        Number(evidence.SourceMethod)!==params.paymentMethodId||Number(evidence.DestMethod)!==params.paymentMethodId||
        String(evidence.Notes??'')!==(params.notes?.trim()??'')||
        !row.SourceCashMoveID||!row.DestCashMoveID||!row.SourceLedgerEntryID||!row.DestLedgerEntryID)
        throw new EmployeeLedgerInterBranchSettlementError('معرف العملية مرتبط بتسوية مختلفة أو غير مكتملة');
    }
    if (row && !row.IsVoided) {
      await assertLinkedSettlementPair(transaction,Number(row.SettlementID),tenant);
      const sourceAfter = await getEmployeeMonthlyBranchBalance(
        params.empId,
        row.SourceBranchID,
        params.payrollMonth, transaction,
      );
      const destAfter = await getEmployeeMonthlyBranchBalance(
        params.empId,
        row.DestBranchID,
        params.payrollMonth, transaction,
      );
      if(!externalTransaction)await transaction.commit();
      return {
        success: true,
        settlementId: Number(row.SettlementID),
        amount: roundMoney(Number(row.Amount)),
        settlementType: row.SettlementType,
        payrollMonth: params.payrollMonth,
        sourceBranchId: Number(row.SourceBranchID),
        destBranchId: Number(row.DestBranchID),
        sourceCashMoveId: row.SourceCashMoveID != null ? Number(row.SourceCashMoveID) : null,
        destCashMoveId: row.DestCashMoveID != null ? Number(row.DestCashMoveID) : null,
        sourceLedgerEntryId: Number(row.SourceLedgerEntryID),
        destLedgerEntryId: Number(row.DestLedgerEntryID),
        sourceBalanceAfter: sourceAfter,
        destBalanceAfter: destAfter,
        totalBefore: roundMoney(sourceAfter + destAfter),
        totalAfter: roundMoney(sourceAfter + destAfter),
        idempotentReplay: true,
      };
    }
  }

    if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&!unifiedEvidenceHandled)throw new EmployeeLedgerInterBranchSettlementError('يلزم تنفيذ التسوية الموحدة المرتبطة بمصدر الرصيد');
    for(const pair of [{branchId:params.sourceBranchId,businessDayId:params.sourceBusinessDayId},{branchId:params.destBranchId,businessDayId:params.destBusinessDayId}].sort((a,b)=>a.branchId-b.branchId)) {
      if(await resolveLegacyBranchTenantId(pair.branchId,transaction)!==tenant) throw new EmployeeLedgerInterBranchSettlementError('نطاق الفرع غير متاح');
      const day=await lockOpenBusinessDay(transaction,pair);
      if(day.newDay!==params.settlementDate) throw new EmployeeLedgerInterBranchSettlementError('تاريخ يوم العمل غير مطابق');
    }
    const employee=await new sql.Request(transaction).input('emp',sql.Int,params.empId).input('tenant',sql.UniqueIdentifier,tenant).query('SELECT EmpID FROM dbo.TblEmp WITH (UPDLOCK,HOLDLOCK) WHERE EmpID=@emp AND TenantId=@tenant AND ISNULL(isActive,1)=1');
    if(employee.recordset.length!==1) throw new EmployeeLedgerInterBranchSettlementError('الموظف غير متاح');
    const method=await new sql.Request(transaction).input('pm',sql.Int,params.paymentMethodId!).input('tenant',sql.UniqueIdentifier,tenant).query(`SELECT PaymentID FROM dbo.TblPaymentMethods WITH (UPDLOCK,HOLDLOCK) WHERE PaymentID=@pm AND TenantId=@tenant
    AND NOT EXISTS(SELECT 1 FROM dbo.TblSettingValues WHERE Name=N'SplitClearingMethodID' AND (TRY_CONVERT(int,Value)=@pm OR TRY_CONVERT(int,Value) IS NULL))`);
    if(method.recordset.length!==1) throw new EmployeeLedgerInterBranchSettlementError('طريقة دفع غير متاحة');
    const liquidity=await new sql.Request(transaction).input('branch',sql.Int,params.sourceBranchId).input('method',sql.Int,params.paymentMethodId!).input('start',sql.Date,params.payrollMonth+'-01').input('end',sql.Date,params.settlementDate).query(`
      SELECT COALESCE(SUM(CASE WHEN inOut=N'in' THEN GrandTolal WHEN inOut=N'out' THEN -GrandTolal ELSE 0 END),0) AS balance
      FROM dbo.TblCashMove WITH (UPDLOCK,HOLDLOCK)
      WHERE BranchID=@branch AND PaymentMethodID=@method AND invDate>=@start AND invDate<DATEADD(day,1,@end)
    `);
    const sourceBal = await getEmployeeMonthlyBranchBalance(
      params.empId,
      params.sourceBranchId,
      params.payrollMonth,
      transaction,
    );
    const destBal = await getEmployeeMonthlyBranchBalance(
      params.empId,
      params.destBranchId,
      params.payrollMonth,
      transaction,
    );
    assertCashSettlementCapacity(amount,sourceBal,destBal,Number(liquidity.recordset[0]?.balance??0));
    const maxAmount = computeMaxSettlementAmount(sourceBal, destBal);
    assertValidSettlementAmount({
      amount,
      maxAmount,
      sourceBranchId: params.sourceBranchId,
      destBranchId: params.destBranchId,
    });

    const projection = projectBalancesAfterSettlement({
      sourceBalance: sourceBal,
      destBalance: destBal,
      amount,
    });

    const branches = await listActiveBranches();
    const sourceMeta = branches.find((b) => b.branchId === params.sourceBranchId);
    const destMeta = branches.find((b) => b.branchId === params.destBranchId);
    if (!sourceMeta || !destMeta) {
      throw new EmployeeLedgerInterBranchSettlementError('فرع غير موجود');
    }

    const header = await new sql.Request(transaction)
      .input('EmpID', sql.Int, params.empId)
      .input('SourceBranchID', sql.Int, params.sourceBranchId)
      .input('DestBranchID', sql.Int, params.destBranchId)
      .input('Amount', sql.Decimal(12, 2), amount)
      .input('SettlementType', sql.NVarChar(40), params.settlementType)
      .input('SettlementDate', sql.Date, params.settlementDate)
      .input('Notes', sql.NVarChar(500), params.notes?.trim() || null)
      .input('SourceBusinessDayID', sql.Int, params.sourceBusinessDayId)
      .input('DestBusinessDayID', sql.Int, params.destBusinessDayId)
      .input('IdempotencyKey', sql.NVarChar(80), params.idempotencyKey?.trim() || null)
      .input('CreatedByUserID', sql.Int, params.createdByUserId)
      .query(`
        INSERT INTO dbo.TblEmpBranchSettlement (
          EmpID, SourceBranchID, DestBranchID, Amount, SettlementType, SettlementDate,
          Notes, SourceBusinessDayID, DestBusinessDayID, IdempotencyKey, CreatedByUserID
        )
        OUTPUT INSERTED.SettlementID
        VALUES (
          @EmpID, @SourceBranchID, @DestBranchID, @Amount, @SettlementType, @SettlementDate,
          @Notes, @SourceBusinessDayID, @DestBusinessDayID, @IdempotencyKey, @CreatedByUserID
        )
      `);
    const settlementId = Number(header.recordset[0].SettlementID);

    let sourceCashMoveId: number | null = null;
    let destCashMoveId: number | null = null;

    if (params.settlementType === 'cash_transfer') {
      const tenantId = await resolveLegacyBranchTenantId(params.sourceBranchId, transaction);
      if (!tenantId) {
        throw new EmployeeLedgerInterBranchSettlementError(
          'تعذر تحديد TenantId لفئات التحويل',
        );
      }
      const cats = await ensureSettlementCashCategories(transaction, tenantId);
      const invTime = getCairoInvTimeDotStr();

      const outInv = await allocateInvID(transaction, 'TblCashMove', 'مصروفات', 5000);
      const inInv = await allocateInvID(transaction, 'TblCashMove', 'ايرادات', 5000);

      const outNotes =
        `تحويل تسوية مستحقات موظف بين الفروع #${settlementId}: خروج من ${sourceMeta.branchCode} → ${destMeta.branchCode}` +
        (params.notes?.trim() ? ` — ${params.notes.trim()}` : '');
      const inNotes =
        `تحويل تسوية مستحقات موظف بين الفروع #${settlementId}: دخول إلى ${destMeta.branchCode} من ${sourceMeta.branchCode}` +
        (params.notes?.trim() ? ` — ${params.notes.trim()}` : '');

      const outIns = await new sql.Request(transaction)
        .input('invID', sql.Int, outInv)
        .input('invType', sql.NVarChar(20), 'مصروفات')
        .input('invDate', sql.Date, params.settlementDate)
        .input('invTime', sql.NVarChar(50), invTime)
        .input('ExpINID', sql.Int, cats.expenseExpInId)
        .input('amount', sql.Decimal(12, 2), amount)
        .input('notes', sql.NVarChar(sql.MAX), outNotes)
        .input('pm', sql.Int, params.paymentMethodId!)
        .input('empId', sql.Int, params.empId)
        .input('branchId', sql.Int, params.sourceBranchId)
        .input('bd', sql.Int, params.sourceBusinessDayId)
        .query(`
          INSERT INTO dbo.TblCashMove (
            invID, invType, invDate, invTime, ClientID, ExpINID, GrandTolal, inOut,
            Notes, ShiftMoveID, PaymentMethodID, EmpID, BranchID, BusinessDayID
          )
          OUTPUT INSERTED.ID
          VALUES (
            @invID, @invType, @invDate, @invTime, NULL, @ExpINID, @amount, N'out',
            @notes, NULL, @pm, @empId, @branchId, @bd
          )
        `);
      sourceCashMoveId = Number(outIns.recordset[0].ID);

      const inIns = await new sql.Request(transaction)
        .input('invID', sql.Int, inInv)
        .input('invType', sql.NVarChar(20), 'ايرادات')
        .input('invDate', sql.Date, params.settlementDate)
        .input('invTime', sql.NVarChar(50), invTime)
        .input('ExpINID', sql.Int, cats.incomeExpInId)
        .input('amount', sql.Decimal(12, 2), amount)
        .input('notes', sql.NVarChar(sql.MAX), inNotes)
        .input('pm', sql.Int, params.paymentMethodId!)
        .input('empId', sql.Int, params.empId)
        .input('branchId', sql.Int, params.destBranchId)
        .input('bd', sql.Int, params.destBusinessDayId)
        .query(`
          INSERT INTO dbo.TblCashMove (
            invID, invType, invDate, invTime, ClientID, ExpINID, GrandTolal, inOut,
            Notes, ShiftMoveID, PaymentMethodID, EmpID, BranchID, BusinessDayID
          )
          OUTPUT INSERTED.ID
          VALUES (
            @invID, @invType, @invDate, @invTime, NULL, @ExpINID, @amount, N'in',
            @notes, NULL, @pm, @empId, @branchId, @bd
          )
        `);
      destCashMoveId = Number(inIns.recordset[0].ID);
    }

    const payrollMonth = params.payrollMonth;

    const sourceLedger = await new sql.Request(transaction)
      .input('BranchID', sql.Int, params.sourceBranchId)
      .input('EmpID', sql.Int, params.empId)
      .input('EntryDate', sql.Date, params.settlementDate)
      .input('Amount', sql.Decimal(12, 2), amount)
      .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
      .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_BRANCH_SETTLEMENT_SOURCE)
      .input('RefID', sql.Int, settlementId)
      .input('CashMoveID', sql.Int, sourceCashMoveId)
      .input(
        'Notes',
        sql.NVarChar(500),
        buildSettlementLedgerNote({
          settlementId,
          counterpartBranchCode: destMeta.branchCode,
          direction: 'source',
          settlementType: params.settlementType,
        }),
      )
      .input('CreatedByUserID', sql.Int, params.createdByUserId)
      .query(`
        INSERT INTO dbo.TblEmpLedgerEntry (
          BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount,
          PayrollMonth, RefType, RefID, CashMoveID, AttendanceID,
          Notes, IsVoided, CreatedByUserID, CreatedAt
        )
        OUTPUT INSERTED.ID
        VALUES (
          @BranchID, @EmpID, @EntryDate, N'debit', N'settlement', @Amount,
          @PayrollMonth, @RefType, @RefID, @CashMoveID, NULL,
          @Notes, 0, @CreatedByUserID, SYSDATETIME()
        )
      `);
    const sourceLedgerEntryId = Number(sourceLedger.recordset[0].ID);

    const destLedger = await new sql.Request(transaction)
      .input('BranchID', sql.Int, params.destBranchId)
      .input('EmpID', sql.Int, params.empId)
      .input('EntryDate', sql.Date, params.settlementDate)
      .input('Amount', sql.Decimal(12, 2), amount)
      .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
      .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_BRANCH_SETTLEMENT_DEST)
      .input('RefID', sql.Int, settlementId)
      .input('CashMoveID', sql.Int, destCashMoveId)
      .input(
        'Notes',
        sql.NVarChar(500),
        buildSettlementLedgerNote({
          settlementId,
          counterpartBranchCode: sourceMeta.branchCode,
          direction: 'dest',
          settlementType: params.settlementType,
        }),
      )
      .input('CreatedByUserID', sql.Int, params.createdByUserId)
      .query(`
        INSERT INTO dbo.TblEmpLedgerEntry (
          BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount,
          PayrollMonth, RefType, RefID, CashMoveID, AttendanceID,
          Notes, IsVoided, CreatedByUserID, CreatedAt
        )
        OUTPUT INSERTED.ID
        VALUES (
          @BranchID, @EmpID, @EntryDate, N'credit', N'settlement', @Amount,
          @PayrollMonth, @RefType, @RefID, @CashMoveID, NULL,
          @Notes, 0, @CreatedByUserID, SYSDATETIME()
        )
      `);
    const destLedgerEntryId = Number(destLedger.recordset[0].ID);

    await new sql.Request(transaction)
      .input('id', sql.BigInt, settlementId)
      .input('srcCash', sql.Int, sourceCashMoveId)
      .input('dstCash', sql.Int, destCashMoveId)
      .input('srcLed', sql.Int, sourceLedgerEntryId)
      .input('dstLed', sql.Int, destLedgerEntryId)
      .query(`
        UPDATE dbo.TblEmpBranchSettlement
        SET SourceCashMoveID = @srcCash,
            DestCashMoveID = @dstCash,
            SourceLedgerEntryID = @srcLed,
            DestLedgerEntryID = @dstLed
        WHERE SettlementID = @id
      `);

    await assertLinkedSettlementPair(transaction,settlementId,tenant);
    // Post-condition: month total across the two branches unchanged
    const sourceAfter = await getEmployeeMonthlyBranchBalance(
      params.empId,
      params.sourceBranchId,
      params.payrollMonth,
      transaction,
    );
    const destAfter = await getEmployeeMonthlyBranchBalance(
      params.empId,
      params.destBranchId,
      params.payrollMonth,
      transaction,
    );
    if (roundMoney(sourceAfter)!==projection.sourceAfter||roundMoney(destAfter)!==projection.destAfter||roundMoney(sourceAfter + destAfter) !== projection.totalBefore) {
      throw new EmployeeLedgerInterBranchSettlementError(
        'فشل التحقق: إجمالي مستحقات الموظف تغيّر بعد التسوية',
      );
    }

    if(!externalTransaction)await transaction.commit();

    return {
      success: true,
      settlementId,
      amount,
      settlementType: params.settlementType,
      payrollMonth: params.payrollMonth,
      sourceBranchId: params.sourceBranchId,
      destBranchId: params.destBranchId,
      sourceCashMoveId,
      destCashMoveId,
      sourceLedgerEntryId,
      destLedgerEntryId,
      sourceBalanceAfter: sourceAfter,
      destBalanceAfter: destAfter,
      totalBefore: projection.totalBefore,
      totalAfter: roundMoney(sourceAfter + destAfter),
    };
  } catch (err) {
    if(externalTransaction)throw err;
    try {
      await transaction.rollback();
    } catch {
      /* ignore */
    }
    if (err instanceof EmployeeLedgerInterBranchSettlementError) throw err;
    if (err instanceof Error && err.message.includes('لا يمكن')) {
      throw new EmployeeLedgerInterBranchSettlementError(err.message);
    }
    if (err instanceof Error && err.message.includes('مبلغ التسوية')) {
      throw new EmployeeLedgerInterBranchSettlementError(err.message);
    }
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('TblEmpBranchSettlement') && message.toLowerCase().includes('invalid object')) {
      throw new EmployeeLedgerInterBranchSettlementError(
        'جدول التسوية غير موجود — شغّل db/migrations/create-emp-branch-settlement.sql',
      );
    }
    // Concurrent duplicate idempotency key → load winner once (no recursion)
    if (
      params.idempotencyKey &&
      (message.includes('UX_TblEmpBranchSettlement_Idempotency') ||
        message.includes('2627') ||
        message.includes('2601'))
    ) {
      const existing = await db
        .request()
        .input('key', sql.NVarChar(80), params.idempotencyKey.trim())
        .query(`
          SELECT TOP 1 s.SettlementID, s.Amount, s.SettlementType, s.EmpID, s.CreatedByUserID,
               CONVERT(varchar(10),s.SettlementDate,23) AS SettlementDate,
               s.SourceBranchID, s.DestBranchID, s.Notes,
               s.SourceCashMoveID, s.DestCashMoveID,
               s.SourceLedgerEntryID, s.DestLedgerEntryID, s.IsVoided,
               src.PaymentMethodID AS SourceMethod, dst.PaymentMethodID AS DestMethod,
               ledger.PayrollMonth AS PayrollMonth
        FROM dbo.TblEmpBranchSettlement s
        LEFT JOIN dbo.TblCashMove src ON src.ID=s.SourceCashMoveID AND src.BranchID=s.SourceBranchID
        LEFT JOIN dbo.TblCashMove dst ON dst.ID=s.DestCashMoveID AND dst.BranchID=s.DestBranchID
        LEFT JOIN dbo.TblEmpLedgerEntry ledger ON ledger.ID=s.SourceLedgerEntryID AND ledger.EmpID=s.EmpID AND ledger.BranchID=s.SourceBranchID
        WHERE s.IdempotencyKey = @key
        `);
      const row = existing.recordset[0];
      if(row) {
      const evidence=row as unknown as Record<string,unknown>;
      if(row.IsVoided||Number(evidence.EmpID)!==params.empId||Number(evidence.CreatedByUserID)!==params.createdByUserId||
        Number(row.SourceBranchID)!==params.sourceBranchId||Number(row.DestBranchID)!==params.destBranchId||
        row.SettlementType!=='cash_transfer'||Number(row.Amount)!==amount||
        evidence.SettlementDate!==params.settlementDate||evidence.PayrollMonth!==params.payrollMonth||
        Number(evidence.SourceMethod)!==params.paymentMethodId||Number(evidence.DestMethod)!==params.paymentMethodId||
        String(evidence.Notes??'')!==(params.notes?.trim()??'')||
        !row.SourceCashMoveID||!row.DestCashMoveID||!row.SourceLedgerEntryID||!row.DestLedgerEntryID)
        throw new EmployeeLedgerInterBranchSettlementError('معرف العملية مرتبط بتسوية مختلفة أو غير مكتملة');
    }
    if (row && !row.IsVoided) {
        await assertLinkedSettlementPair(db,Number(row.SettlementID),tenant);
        const sourceAfter = await getEmployeeMonthlyBranchBalance(
          params.empId,
          Number(row.SourceBranchID),
          params.payrollMonth,
        );
        const destAfter = await getEmployeeMonthlyBranchBalance(
          params.empId,
          Number(row.DestBranchID),
          params.payrollMonth,
        );
        return {
          success: true,
          settlementId: Number(row.SettlementID),
          amount: roundMoney(Number(row.Amount)),
          settlementType: row.SettlementType as SettlementType,
          payrollMonth: params.payrollMonth,
          sourceBranchId: Number(row.SourceBranchID),
          destBranchId: Number(row.DestBranchID),
          sourceCashMoveId: row.SourceCashMoveID != null ? Number(row.SourceCashMoveID) : null,
          destCashMoveId: row.DestCashMoveID != null ? Number(row.DestCashMoveID) : null,
          sourceLedgerEntryId: Number(row.SourceLedgerEntryID),
          destLedgerEntryId: Number(row.DestLedgerEntryID),
          sourceBalanceAfter: sourceAfter,
          destBalanceAfter: destAfter,
          totalBefore: roundMoney(sourceAfter + destAfter),
          totalAfter: roundMoney(sourceAfter + destAfter),
          idempotentReplay: true,
        };
      }
    }
    throw new EmployeeLedgerInterBranchSettlementError(`فشل تنفيذ التسوية: ${message}`);
  }
}

export async function listInterBranchSettlements(params: {
  empId: number;
  tenantId?:string;
  authorizedBranchIds?:number[];
  payrollMonth?:string;
  limit?: number;
}): Promise<
  Array<{
    settlementId: number;
    empId: number;
    sourceBranchId: number;
    sourceBranchCode: string;
    destBranchId: number;
    destBranchCode: string;
    amount: number;
    settlementType: SettlementType;
    settlementDate: string;
    notes: string | null;
    sourceCashMoveId: number | null;
    destCashMoveId: number | null;
    isVoided: boolean;
    createdAt: string;
    createdByUserId: number | null;
  }>
> {
  const db = await getPool();
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
  const ids=[...new Set(params.authorizedBranchIds??[])];
  if(!ids.length||!params.payrollMonth||validateLedgerMonth(params.payrollMonth)) return [];
  const req=db.request().input('empId', sql.Int, params.empId).input('limit', sql.Int, limit)
    .input('tenantId', sql.UniqueIdentifier, requireMasterDataTenantId(params.tenantId,'employee settlement history')).input('month',sql.NVarChar(7),params.payrollMonth);
  ids.forEach((id,i)=>req.input('branch'+i,sql.Int,id));
  const scope=ids.map((_,i)=>'@branch'+i).join(',');
  const result = await req.query(`
      SELECT TOP (@limit)
        s.SettlementID, s.EmpID, s.SourceBranchID, sb.BranchCode AS SourceBranchCode,
        s.DestBranchID, db.BranchCode AS DestBranchCode,
        s.Amount, s.SettlementType,
        CONVERT(varchar(10), s.SettlementDate, 23) AS SettlementDate,
        s.Notes, s.SourceCashMoveID, s.DestCashMoveID, s.IsVoided,
        CONVERT(varchar(19), s.CreatedAt, 126) AS CreatedAt,
        s.CreatedByUserID
      FROM dbo.TblEmpBranchSettlement s
      INNER JOIN dbo.TblBranch sb ON sb.BranchID = s.SourceBranchID
      INNER JOIN dbo.TblBranch db ON db.BranchID = s.DestBranchID
      WHERE s.EmpID = @empId AND s.SourceBranchID IN (${scope}) AND s.DestBranchID IN (${scope})
      AND EXISTS(SELECT 1 FROM dbo.TblEmp e WHERE e.EmpID=s.EmpID AND e.TenantId=@tenantId)
      AND EXISTS(SELECT 1 FROM dbo.TblEmpLedgerEntry l WHERE l.ID=s.SourceLedgerEntryID AND l.PayrollMonth=@month AND l.BranchID=s.SourceBranchID AND l.EmpID=s.EmpID)
      ORDER BY s.SettlementID DESC
    `);

  return result.recordset.map((r: Record<string, unknown>) => ({
    settlementId: Number(r.SettlementID),
    empId: Number(r.EmpID),
    sourceBranchId: Number(r.SourceBranchID),
    sourceBranchCode: String(r.SourceBranchCode),
    destBranchId: Number(r.DestBranchID),
    destBranchCode: String(r.DestBranchCode),
    amount: roundMoney(Number(r.Amount)),
    settlementType: r.SettlementType as SettlementType,
    settlementDate: String(r.SettlementDate),
    notes: r.Notes != null ? String(r.Notes) : null,
    sourceCashMoveId: r.SourceCashMoveID != null ? Number(r.SourceCashMoveID) : null,
    destCashMoveId: r.DestCashMoveID != null ? Number(r.DestCashMoveID) : null,
    isVoided: Boolean(r.IsVoided),
    createdAt: String(r.CreatedAt),
    createdByUserId: r.CreatedByUserID != null ? Number(r.CreatedByUserID) : null,
  }));
}

/**
 * Void settlement via linked reversal (new settlement + reverse ledger/cash), not hard delete.
 * Does NOT require opposite-sign balances — reverses original debit/credit directly.
 */
export async function voidInterBranchSettlement(params: {
  settlementId: number;
  tenantId?:string;
  authorizedBranchIds?:number[];
  cashConfirmed?:boolean;
  settlementDate?:string;
  voidReason: string;
  voidedByUserId: number;
  sourceBusinessDayId: number;
  destBusinessDayId: number;
  paymentMethodId?: number | null;
}, externalTransaction?:LedgerTransaction, unifiedEvidenceHandled=false): Promise<{ success: true; reversalSettlementId: number }> {
  if (!params.voidReason?.trim()) {
    throw new EmployeeLedgerInterBranchSettlementError('سبب الإلغاء مطلوب');
  }
  if (!isEmployeeLedgerDualWriteEnabled()) {
    throw new EmployeeLedgerInterBranchSettlementError(
      'تسوية بين الفروع تتطلب تفعيل EMP_LEDGER_DUAL_WRITE_ENABLED=true',
    );
  }

  const tenant=requireMasterDataTenantId(params.tenantId,'employee settlement reversal');
  if(params.cashConfirmed!==true||!params.settlementDate||!DATE_RE.test(params.settlementDate)||params.paymentMethodId!=null) throw new EmployeeLedgerInterBranchSettlementError('أكد التحويل النقدي العكسي دون تغيير طريقة الدفع');
  const db=await getPool();
  const transaction=externalTransaction??new sql.Transaction(db);
  if(!externalTransaction)await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const found=await new sql.Request(transaction).input('id',sql.BigInt,params.settlementId).query(`
      SELECT s.*, CONVERT(varchar(10),s.SettlementDate,23) AS originalDate
      FROM dbo.TblEmpBranchSettlement s WITH (UPDLOCK,HOLDLOCK)
      WHERE s.SettlementID=@id
    `);
    const row=found.recordset[0];
    if(!row||row.SettlementType!=='cash_transfer') throw new EmployeeLedgerInterBranchSettlementError('التسوية النقدية غير متاحة');
    const originalSourceId=Number(row.SourceBranchID),originalDestId=Number(row.DestBranchID),empId=Number(row.EmpID);
    for(const branchId of [originalSourceId,originalDestId]) if(!params.authorizedBranchIds?.includes(branchId)||await resolveLegacyBranchTenantId(branchId,transaction)!==tenant) throw new EmployeeLedgerInterBranchSettlementError('نطاق الفرع غير متاح');
    const employee=await new sql.Request(transaction).input('emp',sql.Int,empId).input('tenant',sql.UniqueIdentifier,tenant).query('SELECT EmpID FROM dbo.TblEmp WHERE EmpID=@emp AND TenantId=@tenant');
    if(employee.recordset.length!==1) throw new EmployeeLedgerInterBranchSettlementError('الموظف غير متاح');
    const amount=settlementCents(Number(row.Amount))/100;
    if(row.IsVoided) {
      const replay=await new sql.Request(transaction).input('id',sql.BigInt,params.settlementId).input('peer',sql.BigInt,row.ReversalOfSettlementID).query(`
        SELECT SettlementID FROM dbo.TblEmpBranchSettlement
        WHERE SettlementID=@peer AND ReversalOfSettlementID=@id AND IsVoided=0
          AND SourceCashMoveID IS NOT NULL AND DestCashMoveID IS NOT NULL AND SourceLedgerEntryID IS NOT NULL AND DestLedgerEntryID IS NOT NULL
      `);
      if(replay.recordset.length!==1) throw new EmployeeLedgerInterBranchSettlementError('مرجع العكس غير مكتمل');
      await assertLinkedSettlementPair(transaction,Number(replay.recordset[0].SettlementID),tenant);
      if(!externalTransaction)await transaction.commit();return {success:true,reversalSettlementId:Number(replay.recordset[0].SettlementID)};
    }
    if(UNIFIED_EMPLOYEE_EXPENSE_ALLOCATOR_AVAILABLE&&!unifiedEvidenceHandled)throw new EmployeeLedgerInterBranchSettlementError('يلزم عكس التسوية الموحدة المرتبطة بمصدر الرصيد');
    if(row.ReversalOfSettlementID!=null||amount<=0) throw new EmployeeLedgerInterBranchSettlementError('لا يمكن عكس قيد عكسي');
    const settlementDate=params.settlementDate;
    await assertLinkedSettlementPair(transaction,params.settlementId,tenant);
    const proof=await new sql.Request(transaction).input('id',sql.BigInt,params.settlementId).input('tenant',sql.UniqueIdentifier,tenant).query(`
      SELECT l.PayrollMonth, a.PaymentMethodID
      FROM dbo.TblEmpBranchSettlement h
      INNER JOIN dbo.TblCashMove a ON a.ID=h.SourceCashMoveID AND a.BranchID=h.SourceBranchID AND a.EmpID=h.EmpID AND a.inOut=N'out' AND a.GrandTolal=h.Amount
      INNER JOIN dbo.TblCashMove b ON b.ID=h.DestCashMoveID AND b.BranchID=h.DestBranchID AND b.EmpID=h.EmpID AND b.inOut=N'in' AND b.GrandTolal=h.Amount AND a.PaymentMethodID=b.PaymentMethodID
      INNER JOIN dbo.TblPaymentMethods p ON p.PaymentID=a.PaymentMethodID AND p.TenantId=@tenant AND NOT EXISTS(SELECT 1 FROM dbo.TblSettingValues WHERE Name=N'SplitClearingMethodID' AND (TRY_CONVERT(int,Value)=a.PaymentMethodID OR TRY_CONVERT(int,Value) IS NULL))
      INNER JOIN dbo.TblEmpLedgerEntry l ON l.ID=h.SourceLedgerEntryID AND l.EmpID=h.EmpID AND l.BranchID=h.SourceBranchID AND l.CashMoveID=a.ID AND l.RefID=h.SettlementID AND l.EntryReason=N'settlement' AND l.EntryDirection=N'debit' AND l.Amount=h.Amount AND l.IsVoided=0
      INNER JOIN dbo.TblEmpLedgerEntry r ON r.ID=h.DestLedgerEntryID AND r.EmpID=h.EmpID AND r.BranchID=h.DestBranchID AND r.CashMoveID=b.ID AND r.RefID=h.SettlementID AND r.EntryReason=N'settlement' AND r.EntryDirection=N'credit' AND r.Amount=h.Amount AND r.IsVoided=0 AND r.PayrollMonth=l.PayrollMonth
      WHERE h.SettlementID=@id AND h.IsVoided=0
        AND ((l.RefType=N'EmpBranchSettlement:source' AND r.RefType=N'EmpBranchSettlement:dest') OR(l.RefType=N'EmpBranchSettlement' AND r.RefType=N'EmpBranchSettlement'))
        AND ISNULL(a.IsReversed,0)=0 AND ISNULL(b.IsReversed,0)=0 AND a.ReversalOfCashMoveId IS NULL AND b.ReversalOfCashMoveId IS NULL
        AND CONVERT(date,a.invDate)=h.SettlementDate AND CONVERT(date,b.invDate)=h.SettlementDate
        AND l.EntryDate=h.SettlementDate AND r.EntryDate=h.SettlementDate
    `);
    if(proof.recordset.length!==1) throw new EmployeeLedgerInterBranchSettlementError('الحركات الأربع غير مثبتة');
    const paymentMethodId=Number(proof.recordset[0].PaymentMethodID),payrollMonth=String(proof.recordset[0].PayrollMonth);
    if(validateLedgerMonth(payrollMonth)||settlementDate.slice(0,7)!==payrollMonth) throw new EmployeeLedgerInterBranchSettlementError('عكس التسوية خلال نفس شهر العمل فقط');
    for(const pair of [{branchId:originalSourceId,businessDayId:params.sourceBusinessDayId},{branchId:originalDestId,businessDayId:params.destBusinessDayId}].sort((a,b)=>a.branchId-b.branchId)){
      const day=await lockOpenBusinessDay(transaction,pair);if(day.newDay!==settlementDate) throw new EmployeeLedgerInterBranchSettlementError('تاريخ يوم العمل غير مطابق');
    }
    const liquidity=await new sql.Request(transaction).input('branch',sql.Int,originalDestId).input('method',sql.Int,paymentMethodId).input('start',sql.Date,payrollMonth+'-01').input('end',sql.Date,settlementDate).query(`
      SELECT COALESCE(SUM(CASE WHEN inOut=N'in' THEN GrandTolal WHEN inOut=N'out' THEN -GrandTolal ELSE 0 END),0) AS balance
      FROM dbo.TblCashMove WITH (UPDLOCK,HOLDLOCK)
      WHERE BranchID=@branch AND PaymentMethodID=@method AND invDate>=@start AND invDate<DATEADD(day,1,@end)
    `);
    if(settlementCents(Number(liquidity.recordset[0]?.balance??0))<settlementCents(amount)) throw new EmployeeLedgerInterBranchSettlementError('لا توجد سيولة مثبتة للعكس');
    const beforeSource=await getEmployeeMonthlyBranchBalance(empId,originalSourceId,payrollMonth,transaction);
    const beforeDest=await getEmployeeMonthlyBranchBalance(empId,originalDestId,payrollMonth,transaction);
    const branches=await listActiveBranches();
    const sourceMeta=branches.find(b=>b.branchId===originalSourceId),destMeta=branches.find(b=>b.branchId===originalDestId);
    if(!sourceMeta||!destMeta) throw new EmployeeLedgerInterBranchSettlementError('فرع غير متاح');
    const idemKey=`void:${params.settlementId}`;
    // Reversal header: cash/ledger flow is opposite (dest → source of original)
    const header = await new sql.Request(transaction)
      .input('EmpID', sql.Int, empId)
      .input('SourceBranchID', sql.Int, originalDestId)
      .input('DestBranchID', sql.Int, originalSourceId)
      .input('Amount', sql.Decimal(12, 2), amount)
      .input('SettlementType', sql.NVarChar(40), row.SettlementType)
      .input('SettlementDate', sql.Date, settlementDate)
      .input(
        'Notes',
        sql.NVarChar(500),
        `إلغاء تسوية #${params.settlementId}: ${params.voidReason.trim()}`,
      )
      .input('SourceBusinessDayID', sql.Int, params.destBusinessDayId)
      .input('DestBusinessDayID', sql.Int, params.sourceBusinessDayId)
      .input('IdempotencyKey', sql.NVarChar(80), idemKey)
      .input('CreatedByUserID', sql.Int, params.voidedByUserId)
      .input('ReversalOf', sql.BigInt, params.settlementId)
      .query(`
        INSERT INTO dbo.TblEmpBranchSettlement (
          EmpID, SourceBranchID, DestBranchID, Amount, SettlementType, SettlementDate,
          Notes, SourceBusinessDayID, DestBusinessDayID, IdempotencyKey, CreatedByUserID,
          ReversalOfSettlementID
        )
        OUTPUT INSERTED.SettlementID
        VALUES (
          @EmpID, @SourceBranchID, @DestBranchID, @Amount, @SettlementType, @SettlementDate,
          @Notes, @SourceBusinessDayID, @DestBusinessDayID, @IdempotencyKey, @CreatedByUserID,
          @ReversalOf
        )
      `);
    const reversalSettlementId = Number(header.recordset[0].SettlementID);

    let revSourceCashMoveId: number | null = null;
    let revDestCashMoveId: number | null = null;

    if (row.SettlementType === 'cash_transfer') {
      const tenantId = await resolveLegacyBranchTenantId(originalSourceId, transaction);
      if (!tenantId) {
        throw new EmployeeLedgerInterBranchSettlementError(
          'تعذر تحديد TenantId لفئات التحويل',
        );
      }
      const cats = await ensureSettlementCashCategories(transaction, tenantId);
      const invTime = getCairoInvTimeDotStr();
      const outInv = await allocateInvID(transaction, 'TblCashMove', 'مصروفات', 5000);
      const inInv = await allocateInvID(transaction, 'TblCashMove', 'ايرادات', 5000);

      const outNotes =
        `تحويل تسوية مستحقات موظف بين الفروع #${reversalSettlementId} (إلغاء #${params.settlementId}): خروج من ${destMeta.branchCode} → ${sourceMeta.branchCode}`;
      const inNotes =
        `تحويل تسوية مستحقات موظف بين الفروع #${reversalSettlementId} (إلغاء #${params.settlementId}): دخول إلى ${sourceMeta.branchCode} من ${destMeta.branchCode}`;

      const outIns = await new sql.Request(transaction)
        .input('invID', sql.Int, outInv)
        .input('invType', sql.NVarChar(20), 'مصروفات')
        .input('invDate', sql.Date, settlementDate)
        .input('invTime', sql.NVarChar(50), invTime)
        .input('ExpINID', sql.Int, cats.expenseExpInId)
        .input('amount', sql.Decimal(12, 2), amount)
        .input('notes', sql.NVarChar(sql.MAX), outNotes)
        .input('pm', sql.Int, paymentMethodId!)
        .input('empId', sql.Int, empId)
        .input('branchId', sql.Int, originalDestId)
        .input('bd', sql.Int, params.destBusinessDayId)
        .query(`
          INSERT INTO dbo.TblCashMove (
            invID, invType, invDate, invTime, ClientID, ExpINID, GrandTolal, inOut,
            Notes, ShiftMoveID, PaymentMethodID, EmpID, BranchID, BusinessDayID
          )
          OUTPUT INSERTED.ID
          VALUES (
            @invID, @invType, @invDate, @invTime, NULL, @ExpINID, @amount, N'out',
            @notes, NULL, @pm, @empId, @branchId, @bd
          )
        `);
      revSourceCashMoveId = Number(outIns.recordset[0].ID);

      const inIns = await new sql.Request(transaction)
        .input('invID', sql.Int, inInv)
        .input('invType', sql.NVarChar(20), 'ايرادات')
        .input('invDate', sql.Date, settlementDate)
        .input('invTime', sql.NVarChar(50), invTime)
        .input('ExpINID', sql.Int, cats.incomeExpInId)
        .input('amount', sql.Decimal(12, 2), amount)
        .input('notes', sql.NVarChar(sql.MAX), inNotes)
        .input('pm', sql.Int, paymentMethodId!)
        .input('empId', sql.Int, empId)
        .input('branchId', sql.Int, originalSourceId)
        .input('bd', sql.Int, params.sourceBusinessDayId)
        .query(`
          INSERT INTO dbo.TblCashMove (
            invID, invType, invDate, invTime, ClientID, ExpINID, GrandTolal, inOut,
            Notes, ShiftMoveID, PaymentMethodID, EmpID, BranchID, BusinessDayID
          )
          OUTPUT INSERTED.ID
          VALUES (
            @invID, @invType, @invDate, @invTime, NULL, @ExpINID, @amount, N'in',
            @notes, NULL, @pm, @empId, @branchId, @bd
          )
        `);
      revDestCashMoveId = Number(inIns.recordset[0].ID);
    }

    // Reverse ledger: credit original source, debit original dest (same payroll month)
    const creditOriginalSource = await new sql.Request(transaction)
      .input('BranchID', sql.Int, originalSourceId)
      .input('EmpID', sql.Int, empId)
      .input('EntryDate', sql.Date, settlementDate)
      .input('Amount', sql.Decimal(12, 2), amount)
      .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
      .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_BRANCH_SETTLEMENT_DEST)
      .input('RefID', sql.Int, reversalSettlementId)
      .input('CashMoveID', sql.Int, revDestCashMoveId)
      .input(
        'Notes',
        sql.NVarChar(500),
        `إلغاء تسوية بين الفروع #${params.settlementId} — إعادة رصيد ${sourceMeta.branchCode}`,
      )
      .input('CreatedByUserID', sql.Int, params.voidedByUserId)
      .query(`
        INSERT INTO dbo.TblEmpLedgerEntry (
          BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount,
          PayrollMonth, RefType, RefID, CashMoveID, AttendanceID,
          Notes, IsVoided, CreatedByUserID, CreatedAt
        )
        OUTPUT INSERTED.ID
        VALUES (
          @BranchID, @EmpID, @EntryDate, N'credit', N'settlement', @Amount,
          @PayrollMonth, @RefType, @RefID, @CashMoveID, NULL,
          @Notes, 0, @CreatedByUserID, SYSDATETIME()
        )
      `);

    const debitOriginalDest = await new sql.Request(transaction)
      .input('BranchID', sql.Int, originalDestId)
      .input('EmpID', sql.Int, empId)
      .input('EntryDate', sql.Date, settlementDate)
      .input('Amount', sql.Decimal(12, 2), amount)
      .input('PayrollMonth', sql.NVarChar(7), payrollMonth)
      .input('RefType', sql.NVarChar(80), EMP_LEDGER_REF_TYPE_BRANCH_SETTLEMENT_SOURCE)
      .input('RefID', sql.Int, reversalSettlementId)
      .input('CashMoveID', sql.Int, revSourceCashMoveId)
      .input(
        'Notes',
        sql.NVarChar(500),
        `إلغاء تسوية بين الفروع #${params.settlementId} — خصم من ${destMeta.branchCode}`,
      )
      .input('CreatedByUserID', sql.Int, params.voidedByUserId)
      .query(`
        INSERT INTO dbo.TblEmpLedgerEntry (
          BranchID, EmpID, EntryDate, EntryDirection, EntryReason, Amount,
          PayrollMonth, RefType, RefID, CashMoveID, AttendanceID,
          Notes, IsVoided, CreatedByUserID, CreatedAt
        )
        OUTPUT INSERTED.ID
        VALUES (
          @BranchID, @EmpID, @EntryDate, N'debit', N'settlement', @Amount,
          @PayrollMonth, @RefType, @RefID, @CashMoveID, NULL,
          @Notes, 0, @CreatedByUserID, SYSDATETIME()
        )
      `);

    await new sql.Request(transaction)
      .input('id', sql.BigInt, reversalSettlementId)
      .input('srcCash', sql.Int, revSourceCashMoveId)
      .input('dstCash', sql.Int, revDestCashMoveId)
      .input('srcLed', sql.Int, Number(debitOriginalDest.recordset[0].ID))
      .input('dstLed', sql.Int, Number(creditOriginalSource.recordset[0].ID))
      .query(`
        UPDATE dbo.TblEmpBranchSettlement
        SET SourceCashMoveID = @srcCash,
            DestCashMoveID = @dstCash,
            SourceLedgerEntryID = @srcLed,
            DestLedgerEntryID = @dstLed
        WHERE SettlementID = @id
      `);

    await assertLinkedSettlementPair(transaction,reversalSettlementId,tenant);
    await new sql.Request(transaction)
      .input('id', sql.BigInt, params.settlementId)
      .input('reason', sql.NVarChar(500), params.voidReason.trim())
      .input('userId', sql.Int, params.voidedByUserId)
      .input('rev', sql.BigInt, reversalSettlementId)
      .query(`
        UPDATE dbo.TblEmpBranchSettlement
        SET IsVoided = 1,
            VoidReason = @reason,
            VoidedAt = SYSDATETIME(),
            VoidedByUserID = @userId,
            ReversalOfSettlementID = @rev
        WHERE SettlementID = @id AND IsVoided = 0
      `);

    const afterSource=await getEmployeeMonthlyBranchBalance(empId,originalSourceId,payrollMonth,transaction);
    const afterDest=await getEmployeeMonthlyBranchBalance(empId,originalDestId,payrollMonth,transaction);
    if(settlementCents(afterSource)!==settlementCents(beforeSource)+settlementCents(amount)||settlementCents(afterDest)!==settlementCents(beforeDest)-settlementCents(amount)) throw new EmployeeLedgerInterBranchSettlementError('فشل مطابقة أرصدة العكس');
    if(!externalTransaction)await transaction.commit();
    return { success: true, reversalSettlementId };
  } catch (err) {
    if(externalTransaction)throw err;
    try {
      await transaction.rollback();
    } catch {
      /* ignore */
    }
    if (err instanceof EmployeeLedgerInterBranchSettlementError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new EmployeeLedgerInterBranchSettlementError(`فشل إلغاء التسوية: ${message}`);
  }
}
