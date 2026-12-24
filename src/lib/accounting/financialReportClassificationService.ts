import 'server-only';
import type {ProductCashSlice} from '@/lib/services/partnerProductAllocationEvidence';
import { verifiedEmployeeTipSql } from '@/lib/accounting/verifiedEmployeeTipsSql';
import { companyCashMovePredicate } from '@/lib/reports/companyInvoiceScope';
import { INTERNAL_PAYMENT_TRANSFER_START, isInternalPaymentTransferSql } from '@/lib/treasury/internalPaymentTransferSql';

import { getPool, sql } from '@/lib/db';
import { getMonthDateRange, roundMoney } from '@/lib/reportMonthUtils';
import { isFinancialReportClassificationEnabled, buildDisabledClassificationPayload } from '@/lib/accounting/financialReportFlags';
import {
  aggregateClassifiedCashMoves,
  computeCleanNetProfit,
  createEmptyClassifiedTotals,
  type CashMoveForReportInput,
} from '@/lib/accounting/financialReportClassification';
import { getPayrollExpenseFromLedger, getPayrollExpenseFromLedgerForDateRange } from '@/lib/accounting/payrollExpenseFromLedger';
import type {
  ClassifiedTotals,
  ClassificationBreakdownItem,
  FinancialReportClassificationPayload,
} from '@/lib/types/financial-report-classification';

export interface DateRangeClassificationParams {
  startDate: string;
  endDate: string;
  companyReport?: boolean;
  productCashSlices?:readonly ProductCashSlice[];
  /** Invoice-based sales revenue override for profit semantics */
  salesRevenueOverride?: number | null;
  invTypeFilter?: 'all' | 'income' | 'expense';
  branchId?: number | null;
}

export interface MonthClassificationParams {
  year: number;
  month: number;
  companyReport?: boolean;
  productCashSlices?:readonly ProductCashSlice[];
  salesRevenueOverride?: number | null;
  invTypeFilter?: 'all' | 'income' | 'expense';
  branchId?: number | null;
}

interface DbCashMoveRow {
  cashMoveId:number;
  invType: string;
  inOut: string;
  amount: number;
  categoryName: string | null;
  isPayrollDeduction: boolean;
  isEmployeePayrollIncome: boolean;
  txnKind: string | null;
  empIdFromMap: number | null;
  empId: number | null;
  paymentTransferPolicyActive: number;
  internalPaymentTransfer: number;
  verifiedEmployeeTip: number;
}

function cashMoveClassificationQuery(companyReport: boolean) {
  return `
  SELECT
    cm.ID AS cashMoveId,
    cm.invType,
    cm.inOut,
    cm.GrandTolal AS amount,
    ISNULL(cat.CatName, N'') AS categoryName,
    ISNULL(cm.IsPayrollDeduction, 0) AS isPayrollDeduction,
    ISNULL(cm.IsEmployeePayrollIncome, 0) AS isEmployeePayrollIncome,
    cm.EmpID AS empId,
    map.TxnKind AS txnKind,
    map.EmpID AS empIdFromMap,
    CASE WHEN ${verifiedEmployeeTipSql('cm', 'cat')} THEN 1 ELSE 0 END AS verifiedEmployeeTip,
    CASE WHEN cm.invDate >= CONVERT(date, '${INTERNAL_PAYMENT_TRANSFER_START}', 112) THEN 1 ELSE 0 END AS paymentTransferPolicyActive,
    ${companyReport ? '0' : `CASE WHEN ${isInternalPaymentTransferSql()} THEN 1 ELSE 0 END`} AS internalPaymentTransfer
  FROM dbo.TblCashMove cm
  LEFT JOIN dbo.TblExpINCat cat ON cat.ExpINID = cm.ExpINID
  OUTER APPLY (
    SELECT TOP 1 m.TxnKind, m.EmpID
    FROM dbo.TblExpCatEmpMap m
    WHERE m.ExpINID = cm.ExpINID AND m.IsActive = 1
    ORDER BY m.ID DESC
  ) map
  WHERE cm.invDate >= @startDate AND cm.invDate <= @endDate
`;
}

function mapDbRow(row: DbCashMoveRow): CashMoveForReportInput {
  return {
    invType: row.invType,
    inOut: row.inOut,
    amount: Number(row.amount) || 0,
    categoryName: row.categoryName,
    isPayrollDeduction: Boolean(row.isPayrollDeduction),
    isEmployeePayrollIncome: Boolean(row.isEmployeePayrollIncome),
    txnKind: row.txnKind,
    empIdFromMap: row.empIdFromMap,
    empId: row.empId,
    verifiedEmployeeTip: Boolean(row.verifiedEmployeeTip),
    paymentTransferPolicyActive: Boolean(row.paymentTransferPolicyActive),
    internalPaymentTransfer: Boolean(row.internalPaymentTransfer),
  };
}

function filterRowsByInvType(
  rows: CashMoveForReportInput[],
  filter: 'all' | 'income' | 'expense',
): CashMoveForReportInput[] {
  if (filter === 'all') return rows;
  if (filter === 'income') {
    return rows.filter(
      (r) => r.inOut === 'in' && (r.invType === 'ايرادات' || r.invType === 'مبيعات' || r.invType === 'مبيعات بالكارت'),
    );
  }
  return rows.filter((r) => r.inOut === 'out' && r.invType === 'مصروفات');
}

export async function fetchCashMovesForClassification(
  startDate: string,
  endDate: string,
  branchId?: number | null,
  companyReport = false,
  productCashSlices?:readonly ProductCashSlice[],
): Promise<CashMoveForReportInput[]> {
  const db = await getPool();
  const request = db
    .request()
    .input('startDate', sql.Date, startDate)
    .input('endDate', sql.Date, endDate);
  const branchClause =
    branchId != null && branchId > 0 ? 'AND cm.BranchID = @branchId' : '';
  if (branchId != null && branchId > 0) {
    request.input('branchId', sql.Int, branchId);
  }
  const result = await request.query(`
${cashMoveClassificationQuery(companyReport)}
${branchClause}
${companyReport ? 'AND ' + companyCashMovePredicate() : ''}
`);

  const rows=result.recordset as DbCashMoveRow[];
  return (productCashSlices&&companyReport?removeProductSlicesFromClassifiedRows(rows,productCashSlices):rows).map(mapDbRow);
}

/** Preserve the ordinary remainder of a partially allocated cash movement. */
export function removeProductSlicesFromClassifiedRows<T extends {cashMoveId:number;invType:string;inOut:string;amount:number}>(rows:readonly T[],slices:readonly ProductCashSlice[]):T[]{
 const byId=new Map(slices.map(s=>[s.cashMoveId,s])),seen=new Set<number>();
 if(byId.size!==slices.length)throw Error('Duplicate product cash slice');
 const result:T[]=[];
 for(const row of rows){
   const slice=byId.get(row.cashMoveId);
   if(!slice){result.push(row);continue;}
   const raw=Math.round(Number(row.amount)*100);
   if(seen.has(row.cashMoveId)||row.invType!=='مصروفات'||row.inOut!=='out'||raw!==slice.cashAmountMinor||slice.allocatedMinor<=0||slice.allocatedMinor>raw)
     throw Error('Product cash slice does not match classified expense');
   seen.add(row.cashMoveId);
   if(raw>slice.allocatedMinor)result.push({...row,amount:(raw-slice.allocatedMinor)/100});
 }
 if(seen.size!==byId.size)throw Error('Product cash slice missing from classified expense report');
 return result;
}

export async function buildClassifiedReportForDateRange(
  params: DateRangeClassificationParams,
): Promise<{
  classifiedTotals: ClassifiedTotals;
  classificationBreakdown: ClassificationBreakdownItem[];
  payrollExpenseFromLedger: number;
}> {
  const allRows = await fetchCashMovesForClassification(
    params.startDate,
    params.endDate,
    params.branchId,
    params.companyReport,
    params.productCashSlices,
  );
  const filteredRows = filterRowsByInvType(allRows, params.invTypeFilter ?? 'all');
  const { classifiedTotals, classificationBreakdown } = aggregateClassifiedCashMoves(filteredRows);

  const payroll = params.startDate.slice(0, 7) === params.endDate.slice(0, 7)
    ? await getPayrollExpenseFromLedger({
        year: parseInt(params.startDate.slice(0, 4), 10),
        month: parseInt(params.startDate.slice(5, 7), 10),
        branchId: params.branchId,
      })
    : await getPayrollExpenseFromLedgerForDateRange({
        startDate: params.startDate,
        endDate: params.endDate,
        branchId: params.branchId,
      });

  classifiedTotals.payrollExpenseFromLedger = payroll.totalPayrollExpense;

  if (params.salesRevenueOverride != null && params.salesRevenueOverride >= 0) {
    classifiedTotals.salesRevenue = roundMoney(params.salesRevenueOverride);
  }

  classifiedTotals.cleanNetProfit = computeCleanNetProfit(classifiedTotals);

  return {
    classifiedTotals,
    classificationBreakdown,
    payrollExpenseFromLedger: payroll.totalPayrollExpense,
  };
}

export async function buildClassifiedReportForMonth(
  params: MonthClassificationParams,
): Promise<{
  classifiedTotals: ClassifiedTotals;
  classificationBreakdown: ClassificationBreakdownItem[];
  payrollExpenseFromLedger: number;
}> {
  const { startDate, endDate } = getMonthDateRange(params.year, params.month);
  return buildClassifiedReportForDateRange({
    startDate,
    endDate,
    companyReport: params.companyReport,
    productCashSlices:params.productCashSlices,
    salesRevenueOverride: params.salesRevenueOverride,
    invTypeFilter: params.invTypeFilter,
    branchId: params.branchId,
  });
}


export async function maybeBuildClassificationPayload(
  params: MonthClassificationParams & {
    legacyTotals?: Record<string, number>;
  },
): Promise<FinancialReportClassificationPayload> {
  if (!isFinancialReportClassificationEnabled()) {
    return buildDisabledClassificationPayload();
  }

  const { classifiedTotals, classificationBreakdown } =
    await buildClassifiedReportForMonth(params);

  return {
    classificationEnabled: true,
    legacyTotals: params.legacyTotals,
    classifiedTotals,
    classificationBreakdown,
  };
}

export async function maybeBuildClassificationPayloadForDateRange(
  params: DateRangeClassificationParams & {
    legacyTotals?: Record<string, number>;
  },
): Promise<FinancialReportClassificationPayload> {
  if (!isFinancialReportClassificationEnabled()) {
    return buildDisabledClassificationPayload();
  }

  const { classifiedTotals, classificationBreakdown } =
    await buildClassifiedReportForDateRange(params);

  return {
    classificationEnabled: true,
    legacyTotals: params.legacyTotals,
    classifiedTotals,
    classificationBreakdown,
  };
}

export function mergeIncomeOnlyClassification(
  payload: FinancialReportClassificationPayload,
): FinancialReportClassificationPayload {
  if (!payload.classifiedTotals) return payload;

  const totals = { ...payload.classifiedTotals };
  totals.cashOutTotal = 0;
  totals.operatingExpense = 0;
  totals.employeeAdvances = 0;
  totals.employeePayouts = 0;
  totals.legacyPayrollExpense = 0;
  totals.internalTransfers = 0;
  totals.uncategorizedCashOut = 0;
  totals.cleanNetProfit = computeCleanNetProfit(totals);

  return {
    ...payload,
    classifiedTotals: totals,
    classificationBreakdown: payload.classificationBreakdown?.filter(
      (item) => !item.bucket.endsWith('Out')
        && !['operatingExpense', 'employeeAdvances', 'employeePayouts', 'legacyPayrollExpense', 'internalTransfers'].includes(item.bucket),
    ),
  };
}

export function mergeExpenseOnlyClassification(
  payload: FinancialReportClassificationPayload,
): FinancialReportClassificationPayload {
  if (!payload.classifiedTotals) return payload;

  const base = createEmptyClassifiedTotals();
  const src = payload.classifiedTotals;
  base.operatingExpense = src.operatingExpense;
  base.employeeAdvances = src.employeeAdvances;
  base.employeePayouts = src.employeePayouts;
  base.legacyPayrollExpense = src.legacyPayrollExpense;
  base.internalTransfers = src.internalTransfers;
  base.uncategorizedCashOut = src.uncategorizedCashOut;
  base.payrollExpenseFromLedger = src.payrollExpenseFromLedger;
  base.cashOutTotal = src.cashOutTotal;

  return {
    ...payload,
    classifiedTotals: base,
    classificationBreakdown: payload.classificationBreakdown?.filter(
      (item) =>
        ['operatingExpense', 'employeeAdvances', 'employeePayouts', 'legacyPayrollExpense', 'internalTransfers', 'payrollExpenseFromLedger', 'uncategorizedCashOut'].includes(item.bucket),
    ),
  };
}
