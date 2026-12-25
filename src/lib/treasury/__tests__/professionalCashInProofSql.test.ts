import { expect, it } from 'vitest';
import { professionalCashInProofSql } from '../professionalCashInProofSql';

it('does not mention optional payroll tables if their schema has not been established', () => {
  const sql = professionalCashInProofSql({ hasLedger: false, hasSettlement: false });
  expect(sql).not.toContain('TblEmpLedgerEntry');
  expect(sql).not.toContain('TblEmpBranchSettlement');
  expect(sql).toContain("N'إيراد آخر للمحل'");
  expect(sql).not.toContain('cm.Notes');
});

it('funding depends on a unique, same-tenant, exact active linked credit, not its category name', () => {
  const sql = professionalCashInProofSql({ hasLedger: true, hasSettlement: false });
  expect(sql).toContain("fund.EntryReason = N'employee_funding'");
  expect(sql).toContain("fund.RefType = N'TblCashMove'");
  expect(sql).toContain('fund.CashMoveID = cm.ID');
  expect(sql).toContain('fund.RefID = cm.ID');
  expect(sql).toContain('fund.BranchID = cm.BranchID');
  expect(sql).toContain("fund.EntryDirection = N'credit'");
  expect(sql).toContain('fund.Amount = cm.GrandTolal');
  expect(sql).toContain('fp.TenantId = @tenantId');
  expect(sql).toContain('SELECT COUNT(*)');
  expect(sql).not.toContain("N'تمويل من موظف'");
});

it('separates identified tips, cash-backed employee branch settlements and unknown legacy rows', () => {
  const sql = professionalCashInProofSql({ hasLedger: true, hasSettlement: true, verifiedTipSql: 'verifiedSameBranchTip = 1' });
  expect(sql).toContain("WHEN (verifiedSameBranchTip = 1) THEN N'employee-tips'");
  expect(sql).toContain("s.SettlementType = N'cash_transfer'");
  expect(sql).toContain('s.DestCashMoveID = cm.ID');
  expect(sql).toContain('s.DestBranchID = cm.BranchID');
  expect(sql).toContain('s.DestLedgerEntryID = incomingLedger.ID');
  expect(sql).toContain('s.SourceLedgerEntryID = outgoingLedger.ID');
  expect(sql).toContain('incomingLedger.IsVoided = 0 AND incomingLedger.EntryDate = s.SettlementDate');
  expect(sql).toContain('outgoingLedger.IsVoided = 0 AND outgoingLedger.EntryDate = s.SettlementDate');
  expect(sql).toContain('s.IsVoided = 0 AND s.ReversalOfSettlementID IS NULL');
  expect(sql).toContain('sourcePair.CashMoveID = outCash.ID');
  expect(sql).toContain('destPair.CashMoveID = cm.ID');
  expect(sql).toContain('outCash.PaymentMethodID = cm.PaymentMethodID');
  expect(sql).toContain('srcLocation.TenantId = @tenantId');
  expect(sql).toContain('exactSettlement.DestCashMoveID = cm.ID');
  expect(sql).toContain("ELSE NULL END");
  expect(sql).not.toContain('معادلة');
});

it('classifies only complete same-style settlement reference pairs, never mixed or extra roles',()=>{
  const sql=professionalCashInProofSql({hasLedger:true,hasSettlement:true});
  expect(sql).toContain("incomingLedger.RefType=N'EmpBranchSettlement:dest' AND outgoingLedger.RefType=N'EmpBranchSettlement:source'");
  expect(sql).toContain("incomingLedger.RefType=N'EmpBranchSettlement' AND outgoingLedger.RefType=N'EmpBranchSettlement'");
  expect(sql).toContain("refPair.RefType IN(N'EmpBranchSettlement',N'EmpBranchSettlement:source',N'EmpBranchSettlement:dest')");
});
