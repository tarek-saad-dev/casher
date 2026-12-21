import assert from 'node:assert/strict';
import { readScopedTipBeneficiary, scopedTipProofSql, readScopedFundingPayer, scopedFundingProofSql } from '../../src/lib/treasury/scopedTipProof';

async function main() {
  const receipt = { tenantId: 'a', branchId: 2, receiptId: 10, amountCents: 5000 };
  const actor = { tenantId: 'a', activeBranchId: 2, expectedBranchId: 2, hrPageAllowed: true,
    treasuryEvidenceAllowed: true, treasuryReportAllowed: true, reportGrantBranchIds: [2] };
  let reads = 0;
  const name = async () => { reads++; return { tenantId: 'a', employeeId: 1, displayName: 'Synthetic' }; };
  assert.deepEqual(await readScopedTipBeneficiary(actor, receipt, async () => [{ employeeId: 1, ledgerId: 42 }], name),
    { kind: 'employee-tips', displayName: 'Synthetic' });
  let deniedProofReads = 0;
  assert.equal(await readScopedTipBeneficiary({ ...actor, hrPageAllowed: false }, receipt, async () => {
    deniedProofReads++; return [{ employeeId: 1, ledgerId: 42 }];
  }, name), null);
  assert.equal(deniedProofReads, 0);
  assert.equal(await readScopedTipBeneficiary(actor, receipt, async () => [], name), null);
  assert.equal(await readScopedTipBeneficiary(actor, receipt, async () => [{ employeeId: 1, ledgerId: 42 }, { employeeId: 1, ledgerId: 43 }], name), null);
  assert.equal(await readScopedTipBeneficiary(actor, receipt, async () => { throw Error('schema unavailable'); }, name), null);
  assert.equal(reads, 1);
  assert.deepEqual(await readScopedFundingPayer(actor, receipt, async () => [{ employeeId: 1, ledgerId: 42 }], name),
    { role: 'payer', displayName: 'Synthetic' });

  const where = 'cm.invDate BETWEEN @dateFrom AND @dateTo AND cm.PaymentMethodID = @method AND (sm.ID IS NULL OR sm.BranchID = @branchId)';
  const query = scopedTipProofSql(where);
  console.log(`
CREATE TABLE dbo.TblCashMove(ID int, EmpID int, BranchID int, invType nvarchar(20), inOut nvarchar(3), GrandTolal decimal(19,2), invDate date, ExpINID int, IsReversed bit, ReversalOfCashMoveId int, ShiftMoveID int, PaymentMethodID int, IsEmployeePayrollIncome bit);
CREATE TABLE dbo.TblShiftMove(ID int, BranchID int);
CREATE TABLE dbo.TblExpINCat(ExpINID int, TenantId varchar(12), CatName nvarchar(20), ExpINType nvarchar(20));
CREATE TABLE dbo.TblEmp(EmpID int, TenantId varchar(12));
CREATE TABLE dbo.Location(LegacyBranchId int, TenantId varchar(12));
CREATE TABLE dbo.TblEmpLedgerEntry(ID int, CashMoveID int, EntryReason nvarchar(20), IsVoided bit, RefType nvarchar(30), RefID int, EntryDirection nvarchar(10), EmpID int, BranchID int, Amount decimal(19,2), EntryDate date);
INSERT dbo.TblCashMove VALUES (10,1,2,N'ايرادات',N'in',50,'20261221',7,0,NULL,NULL,9,0);
INSERT dbo.TblExpINCat VALUES (7,'a',N'تبس',N'ايرادات');
INSERT dbo.TblEmp VALUES (1,'a');
INSERT dbo.Location VALUES (2,'a');
INSERT dbo.TblEmpLedgerEntry VALUES (42,10,N'tip',0,N'TblCashMove',10,N'credit',1,2,50,'20261221');
DECLARE @r TABLE (employeeId int, ledgerId int);
DECLARE @receiptId int=10,@branchId int=2,@tenantId varchar(12)='a',@receiptCents bigint=5000,@method int=9,
        @dateFrom date='20261221',@dateTo date='20261221';
INSERT @r ${query}
IF (SELECT COUNT(*) FROM @r WHERE employeeId=1 AND ledgerId=42) <> 1 THROW 50001, 'Expected unique exact tip', 1;
DELETE FROM @r;
`);
  for (const [change, reset, label] of [
    ["SET @tenantId='b';", "SET @tenantId='a';", 'wrong tenant'],
    ['SET @branchId=3;', 'SET @branchId=2;', 'wrong branch'],
    ['SET @method=8;', 'SET @method=9;', 'wrong method'],
    ["SET @dateFrom='20261222';", "SET @dateFrom='20261221';", 'outside period'],
    ['SET @receiptCents=4999;', 'SET @receiptCents=5000;', 'amount drift'],
    ['UPDATE dbo.TblCashMove SET IsReversed=1;', 'UPDATE dbo.TblCashMove SET IsReversed=0;', 'reversed'],
    ['UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1;', 'UPDATE dbo.TblEmpLedgerEntry SET IsVoided=0;', 'voided'],
    ['UPDATE dbo.TblEmpLedgerEntry SET RefID=11;', 'UPDATE dbo.TblEmpLedgerEntry SET RefID=10;', 'bad reference'],
    ["INSERT dbo.TblEmpLedgerEntry VALUES (43,10,N'tip',0,N'TblCashMove',10,N'credit',1,2,99,'20261221');", 'DELETE dbo.TblEmpLedgerEntry WHERE ID=43;', 'duplicate active link'],
    ['DELETE dbo.TblEmpLedgerEntry;', '', 'tag alone'],
  ]) {
    console.log(`${change} INSERT @r ${query} IF EXISTS (SELECT 1 FROM @r) THROW 50002, '${label}', 1; ${reset}`);
  }
  const funding = scopedFundingProofSql(where);
  console.log(`
INSERT dbo.TblEmpLedgerEntry VALUES (44,10,N'employee_funding',0,N'TblCashMove',10,N'credit',1,2,50,'20261221');
INSERT @r ${funding}
IF (SELECT COUNT(*) FROM @r WHERE employeeId=1 AND ledgerId=44) <> 1 THROW 50003, 'Expected exact funding payer', 1;
DELETE FROM @r;
`);
  for (const [change, reset, label] of [
    ['UPDATE dbo.TblCashMove SET EmpID=NULL;', 'UPDATE dbo.TblCashMove SET EmpID=1;', 'legacy category fallback'],
    ['UPDATE dbo.TblCashMove SET IsEmployeePayrollIncome=1;', 'UPDATE dbo.TblCashMove SET IsEmployeePayrollIncome=0;', 'payroll mirror'],
    ['UPDATE dbo.TblEmpLedgerEntry SET EmpID=2;', 'UPDATE dbo.TblEmpLedgerEntry SET EmpID=1;', 'different employee'],
    ['UPDATE dbo.TblEmpLedgerEntry SET BranchID=3;', 'UPDATE dbo.TblEmpLedgerEntry SET BranchID=2;', 'different ledger branch'],
    ["UPDATE dbo.TblEmpLedgerEntry SET EntryReason=N'advance_repayment';", "UPDATE dbo.TblEmpLedgerEntry SET EntryReason=N'employee_funding';", 'repayment is not funding'],
    ["INSERT dbo.TblEmpLedgerEntry VALUES (45,10,N'tip',0,N'TblCashMove',10,N'credit',1,2,50,'20261221');", 'DELETE dbo.TblEmpLedgerEntry WHERE ID=45;', 'ambiguous second link'],
  ]) {
    console.log(`${change} INSERT @r ${funding} IF EXISTS (SELECT 1 FROM @r) THROW 50004, '${label}', 1; ${reset}`);
  }
}
main().catch(error => { console.error(error); process.exit(1); });
