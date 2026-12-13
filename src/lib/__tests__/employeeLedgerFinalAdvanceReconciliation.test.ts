import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const reconciliation = readFileSync('src/lib/services/employeeLedgerReconciliationService.ts', 'utf8');
const writer = readFileSync('src/lib/services/employeeLedgerDuesSettlementService.ts', 'utf8');
const advanceQuery = reconciliation.slice(
  reconciliation.indexOf('async function fetchAdvanceCashMoveDetails('),
  reconciliation.indexOf('async function fetchOrphanAdvanceLedgerDebits('),
);

// Query contract only; SQL integration must separately prove cross-month behavior.
describe('final advance reconciliation month contract', () => {
  it('uses the same explicit settlement month marker as the writer, with cash date fallback', () => {
    expect(writer).toContain('FINAL_ADVANCE_SETTLEMENT_NOTE_PREFIX');
    expect(writer).toContain('— صرف مستحقات');
    expect(writer).toContain('entryDate: params.payoutDate');
    expect(writer).toContain('payrollMonth,');
    expect(advanceQuery).toContain('FINAL_ADVANCE_SETTLEMENT_NOTE_PREFIX');
    expect(advanceQuery).toContain('— صرف مستحقات%');
    expect(advanceQuery).toContain('TRY_CONVERT(date, SUBSTRING(cm.Notes');
    expect(advanceQuery).toContain('THEN SUBSTRING(cm.Notes, LEN(@settlementPrefix + N\'x\'), 7)');
    expect(advanceQuery).toContain('ELSE CONVERT(char(7), cm.invDate, 126)');
    expect(advanceQuery).toContain('END = @month');
  });

  it('requires the matching active debit, employee, branch and payroll month', () => {
    expect(advanceQuery).toContain('l.RefID = cm.ID');
    expect(advanceQuery).toContain('l.IsVoided = 0');
    expect(advanceQuery).toContain("l.EntryDirection = N'debit'");
    expect(advanceQuery).toContain('l.BranchID = cm.BranchID');
    expect(advanceQuery).toContain('l.EmpID = resolved.mapEmpId');
    expect(advanceQuery).toContain("buildMonthEntryFilter('l')");
    expect(advanceQuery).toContain("branchFilter('cm.BranchID', branchScope)");
  });
});
