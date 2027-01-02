#!/usr/bin/env npx tsx
/**
 * Partners report, read only, on the VPS. For December 2026 and branches 1 and 3,
 * builds the same report the admin page shows and explains, per employee, why the
 * employees table total (net entitlement) differs from the «الرواتب والسلف المدفوعة» card.
 * No writes. The workflow encrypts this output before it reaches the public log.
 */
import path from 'path';
import Module from 'module';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });
dotenv.config({ path: path.join(__dirname, '..', '..', '.env.local'), override: true });
process.env.CASHER_PARTNERS_OVERRIDES_FILE ||= '/home/casher/.local/state/casher/partners-employee-overrides.json';
// The report reads the signed-in caller's session for its tenant check. This script has no
// request, so it answers with a read-only stand-in for the branch being read (UserID 1).
const reportScope: { tenantId: string | null } = { tenantId: null };
const sessionStub = {
  getSession: async () => (reportScope.tenantId ? { UserID: 1, UserName: 'report', UserLevel: 'admin', TenantId: reportScope.tenantId } : null),
  getSessionPayload: async () => null,
};
const moduleWithLoad = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const originalModuleLoad = moduleWithLoad._load;
moduleWithLoad._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  if (request === '@/lib/session') return sessionStub;
  try {
    const file = moduleWithLoad._resolveFilename(request, parent, isMain);
    if (/[\\/]src[\\/]lib[\\/]session\.ts$/.test(file)) return sessionStub;
  } catch { /* fall through */ }
  return originalModuleLoad.call(moduleWithLoad, request, parent, isMain);
};

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

async function main() {
  const { getPool, closePool } = await import('../../src/lib/db');
  const { buildPartnersMonthlyReport } = await import('../../src/lib/services/partnersReportService');
  const { getEmployeeLedgerSummary } = await import('../../src/lib/services/employeeLedgerService');
  const { resolveLegacyBranchTenantId } = await import('../../src/platform/masterData/tenantScope');
  const year = Number(process.env.REPORT_YEAR || 2026);
  const month = Number(process.env.REPORT_MONTH || 12);
  const ledgerMonth = `${year}-${String(month).padStart(2, '0')}`;
  try {
    await getPool();
    for (const branchId of [1, 3]) {
      reportScope.tenantId = await resolveLegacyBranchTenantId(branchId);
      const report = await buildPartnersMonthlyReport(year, month, branchId);
      const t = report.employeeSummaryTotals;
      const tenantId = await resolveLegacyBranchTenantId(branchId);
      const ledger = await getEmployeeLedgerSummary(ledgerMonth, branchId, { tenantId });
      const ledgerById = new Map(ledger.employees.map((e) => [e.empId, e]));
      console.log(`\n=== branch ${branchId} ${ledgerMonth}`);
      console.log(`table totalNetEntitlement=${t.totalNetEntitlement} card paid=${t.totalPaidSalaryAndAdvances} salary+target=${t.totalSalaryAndTarget} advanceExcess=${t.totalAdvanceExcess} diff=${r2((t.totalPaidSalaryAndAdvances ?? 0) - (t.totalNetEntitlement ?? 0))}`);
      console.log(`summary operatingNet=${report.summary.operatingNet} operatingExpenses=${report.summary.operatingExpenses} storeIncome=${report.summary.storeOtherBusinessIncome} revenue=${report.summary.totalRevenue}`);
      let sumDed = 0;
      for (const row of report.employeeSummary) {
        const net = row.entitlement?.net ?? null;
        const ded = net == null ? null : r2(row.salaryAndTarget - net);
        sumDed += ded ?? 0;
        const l = ledgerById.get(row.employeeId) as Record<string, unknown> | undefined;
        const pick = (k: string) => (l && typeof l[k] === 'number' ? l[k] : 0);
        const diff = r2(row.paidSalaryAndAdvances - (net ?? 0));
        console.log([
          `emp ${row.employeeId} ${row.employeeName}`,
          `salary=${row.ledgerSalary} target=${row.ledgerTarget} s+t=${row.salaryAndTarget}`,
          `advanceExcess=${row.advanceExcess} deductions=${ded} net=${net} paid=${row.paidSalaryAndAdvances} diff=${diff}`,
          `ledger adv=${pick('advanceDebits')} payout=${pick('payoutDebits')} funding=${pick('fundingCredits')} settleIn=${pick('settlementCredits')} settleOut=${pick('settlementDebits')} dedDebits=${pick('deductionDebits')} moneyTaken=${row.moneyTaken}`,
          `special=${row.hasSpecialAccounting ? 1 : 0}`,
        ].join(' | '));
      }
      console.log(`sum deductions=${r2(sumDed)} sum advanceExcess=${t.totalAdvanceExcess}`);
      console.log(`classified cleanNetProfit=${(report as { classifiedPartnerSplit?: { cleanNetProfit?: number } }).classifiedPartnerSplit?.cleanNetProfit} manual=${report.employeeSummary.some((row) => row.hasSpecialAccounting) ? 1 : 0}`);
      const pool = await getPool();
      const ded = await pool.request()
        .input('branchId', branchId).input('pm', ledgerMonth)
        .query(`SELECT l.ID, l.EmpID, CONVERT(varchar(10), l.EntryDate, 23) AS d, l.PayrollMonth, l.Amount, l.RefType, l.CashMoveID, l.Notes
          FROM dbo.TblEmpLedgerEntry l
          WHERE l.BranchID=@branchId AND l.IsVoided=0 AND l.EntryDirection=N'debit' AND l.EntryReason=N'deduction'
            AND (l.PayrollMonth=@pm OR (l.PayrollMonth IS NULL AND l.EntryDate>='2026-12-01' AND l.EntryDate<'2027-01-01'))
          ORDER BY l.EmpID, l.EntryDate`);
      for (const d of ded.recordset) console.log(`ded emp ${d.EmpID} ${d.d} pm=${d.PayrollMonth} ${d.Amount} ref=${d.RefType} cash=${d.CashMoveID ?? '-'} | ${String(d.Notes ?? '').slice(0, 120)}`);
    }
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error('Report failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
