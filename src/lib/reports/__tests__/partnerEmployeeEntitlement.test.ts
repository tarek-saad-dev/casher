import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useHistoricalPartnerSalaryDisplay,historicalPartnerSalaryDisplay,projectPartnerEntitlement, partnerDeductionEvidenceSql, partnerWithdrawalEvidenceSql } from '../partnerEmployeeEntitlement';

describe('partner employee entitlement is a display projection', () => {
  it('shows 7000 − 2000 = 5000 without calling it paid or leaking cash in controlled reports', () => {
    expect(projectPartnerEntitlement({gross:7000,evidence:{deductions:2000,verifiedPeriodWithdrawals:3000},basis:'controlled'}))
      .toEqual({net:5000,basis:'controlled'});
  });
  it('separates partial payment from net and does not infer remaining from salary alone', () => {
    expect(projectPartnerEntitlement({gross:7000,evidence:{deductions:2000,verifiedPeriodWithdrawals:3000},basis:'ledger'}))
      .toEqual({gross:7000,deductions:2000,net:5000,basis:'ledger',verifiedPeriodWithdrawals:3000});
    expect(projectPartnerEntitlement({gross:7000,evidence:{deductions:2000,verifiedPeriodWithdrawals:null},basis:'ledger'})).toMatchObject({verifiedPeriodWithdrawals:null});
  });
  it('withholds net if a cash link is ambiguous rather than guessing a deduction', () => {
    expect(projectPartnerEntitlement({gross:7000,evidence:{deductions:2000,ambiguousDeductions:true,verifiedPeriodWithdrawals:3000},basis:'controlled'})).toEqual({net:null,basis:'controlled'});
    expect(partnerDeductionEvidenceSql).toContain('link.peerCount > 1');
  });
  it('uses explicit payroll month even for late posting and excludes unrelated adjustments', () => {
    expect(partnerDeductionEvidenceSql).toContain("l.EntryReason=N'deduction'");
    expect(partnerDeductionEvidenceSql).not.toContain('adjustment');
    expect(partnerDeductionEvidenceSql).toContain('l.PayrollMonth=@payrollMonth OR (l.PayrollMonth IS NULL');
  });
  it('proves cash by link, amount, unique live row, direction, date, tenant and branch', () => {
    for (const sql of [partnerDeductionEvidenceSql, partnerWithdrawalEvidenceSql]) {
      expect(sql).toContain('e.TenantId=@tenantId');
      expect(sql).toContain('l.BranchID=@branchId');
      expect(sql).toContain('b.TenantId=@tenantId');
    }
    expect(partnerWithdrawalEvidenceSql).toContain('cm.ID=l.CashMoveID AND cm.BranchID=l.BranchID');
    expect(partnerWithdrawalEvidenceSql).toContain('cm.GrandTolal=l.Amount');
    expect(partnerWithdrawalEvidenceSql).toContain('other.ID<>l.ID AND other.IsVoided=0');
    expect(partnerWithdrawalEvidenceSql).toContain('cm.ReversalOfCashMoveId IS NULL');
    expect(partnerWithdrawalEvidenceSql).toContain("l.EntryReason IN (N'advance',N'payout')");
    expect(partnerWithdrawalEvidenceSql).not.toContain('PayrollMonth');
  });
  it('both report variants display only net entitlement on employee rows and PDF', () => {
    const ui = fs.readFileSync('src/components/reports/partners/PartnersEmployeesSection.tsx','utf8');
    expect(ui).toContain('صافي المستحق');
    expect(ui).not.toContain('row.ledgerSalary');
    expect(ui).not.toContain('row.salaryAndTarget');
    expect(ui).not.toContain('row.entitlement.deductions');
    expect(ui).not.toContain('row.entitlement.verifiedPeriodWithdrawals');
    const pdf = fs.readFileSync('src/lib/services/partnersReportPdfService.ts','utf8');
    expect(pdf).toContain('row.entitlement?.net');
    expect(pdf).not.toContain('row.salaryAndTarget');
    expect(pdf).not.toContain('row.paidSalaryAndAdvances');
  });
});

describe('CUT historical display only', () => {
  it('uses branch-specific historical periods and retains December and foreign branch protection', () => {
    for (const [branchId,branchCode] of [[1,'GLEEM'],[3,'CAMP_CAESAR']] as const) {
      for(const [year,month] of [[2025,12],[2026,1],[2026,11]]) expect(useHistoricalPartnerSalaryDisplay({year,month,branchId,branchCode})).toBe(true);
      for(const [year,month] of [[2026,12],[2027,1],[2026,0],[2026,13]]) expect(useHistoricalPartnerSalaryDisplay({year,month,branchId,branchCode})).toBe(false);
    }
    expect(useHistoricalPartnerSalaryDisplay({year:2026,month:11,branchId:7,branchCode:'GLEEM'})).toBe(false);
    expect(useHistoricalPartnerSalaryDisplay({year:2026,month:11,branchId:1,branchCode:'OTHER'})).toBe(false);
  });
  it('retains the original ambiguous net and exposes only the requested historical gross', () => {
    const row={salaryAndTarget:7000,entitlement:{net:null,basis:'controlled'}};
    expect(historicalPartnerSalaryDisplay(row,true)).toEqual({historicalSalaryAndTarget:7000});
    expect(historicalPartnerSalaryDisplay(row,false)).toEqual({});
    expect(historicalPartnerSalaryDisplay({salaryAndTarget:0},true)).toEqual({historicalSalaryAndTarget:0});
    expect(row.entitlement.net).toBeNull();
  });
});