import 'server-only';
import { getPool, sql } from '@/lib/db';
import { roundMoney } from '@/lib/reportMonthUtils';
import { cashMoveHasReversalColumns } from '@/lib/treasury/liveCashMoveSql';
import { partnerDeductionEvidenceSql, partnerWithdrawalEvidenceSql, type PartnerEntitlementEvidence } from '@/lib/reports/partnerEmployeeEntitlement';

export async function getPartnerEntitlementEvidence(args: {
  tenantId: string; branchId: number; payrollMonth: string; start: string; end: string; includeCash: boolean;
}): Promise<Map<number, PartnerEntitlementEvidence>> {
  const db = await getPool();
  const query = (statement: string) => db.request()
    .input('tenantId', sql.UniqueIdentifier, args.tenantId)
    .input('branchId', sql.Int, args.branchId)
    .input('payrollMonth', sql.NVarChar(7), args.payrollMonth)
    .input('start', sql.Date, args.start)
    .input('end', sql.Date, args.end)
    .query(statement);
  const deductions = await query(partnerDeductionEvidenceSql);
  const result = new Map<number, PartnerEntitlementEvidence>();
  for (const row of deductions.recordset) result.set(Number(row.EmpID), { deductions: roundMoney(Number(row.amount)), ambiguousDeductions: Number(row.ambiguous) > 0, verifiedPeriodWithdrawals: null });
  // Old schema without reversal evidence cannot certify a live cash payment.
  if (args.includeCash && await cashMoveHasReversalColumns(db)) {
    const cash = await query(partnerWithdrawalEvidenceSql);
    for (const row of cash.recordset) {
      const id = Number(row.EmpID);
      result.set(id, { deductions: result.get(id)?.deductions ?? 0, ambiguousDeductions: result.get(id)?.ambiguousDeductions, verifiedPeriodWithdrawals: roundMoney(Number(row.amount)) });
    }
  }
  return result;
}
