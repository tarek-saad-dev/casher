import assert from 'node:assert/strict';
import { readRecordedSettlementBeneficiary, scopedRecordedSettlementSql } from '../../src/lib/treasury/scopedRecordedSettlementSql';
import { readScopedSettlementBeneficiary, scopedSettlementProofSql } from '../../src/lib/treasury/scopedSettlementProof';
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
  const grants = { ...actor, reportGrantBranchIds: [1, 2] };
  const titles = new Map([[1, 'Synthetic source'], [2, 'Synthetic destination']]);
  const settlementProof = { employeeId: 1, sourceBranchId: 1, settlementId: 60, sourceCashId: 11, sourceLedgerId: 45, destLedgerId: 46 };
  let settlementReads = 0;
  const readSettlement = async () => { settlementReads++; return [settlementProof]; };
  assert.equal(await readScopedSettlementBeneficiary(actor, receipt, 1, titles, readSettlement, name), null);
  assert.equal(settlementReads, 0);
  assert.deepEqual(await readScopedSettlementBeneficiary(grants, receipt, 1, titles, readSettlement, name),
    { role:'beneficiary', displayName: 'Synthetic', from:'Synthetic source', to:'Synthetic destination' });
  assert.equal(await readScopedSettlementBeneficiary(grants, receipt, 1, titles, async () => [], name), null);
  assert.equal(await readScopedSettlementBeneficiary(grants, receipt, 1, titles, async () => [
    { ...settlementProof, sourceBranchId: 3 },
  ], name), null);

  const settlement = scopedSettlementProofSql(where);
  console.log(`
DELETE dbo.TblEmpLedgerEntry;
INSERT dbo.Location VALUES (1,'a');
INSERT dbo.TblCashMove VALUES (11,1,1,N'مصروفات',N'out',50,'20261221',7,0,NULL,NULL,9,0);
CREATE TABLE dbo.TblEmpBranchSettlement(SettlementID int, EmpID int, SourceBranchID int, DestBranchID int,
  Amount decimal(19,2), SettlementType nvarchar(20), SettlementDate date, IsVoided bit,
  ReversalOfSettlementID int, SourceCashMoveID int, DestCashMoveID int, SourceLedgerEntryID int, DestLedgerEntryID int);
INSERT dbo.TblEmpBranchSettlement VALUES (60,1,1,2,50,N'cash_transfer','20261221',0,NULL,11,10,45,46);
INSERT dbo.TblEmpLedgerEntry VALUES (45,11,N'settlement',0,N'EmpBranchSettlement',60,N'debit',1,1,50,'20261221'),
  (46,10,N'settlement',0,N'EmpBranchSettlement',60,N'credit',1,2,50,'20261221');
DECLARE @sourceBranchId int=1;
DECLARE @s TABLE (employeeId int, settlementId int, sourceBranchId int, sourceCashId int, sourceLedgerId int, destLedgerId int);
INSERT @s ${settlement}
IF (SELECT COUNT(*) FROM @s WHERE employeeId=1 AND settlementId=60 AND sourceBranchId=1 AND sourceCashId=11
    AND sourceLedgerId=45 AND destLedgerId=46) <> 1 THROW 50005, 'Expected exact settlement', 1;
DELETE FROM @s;
`);
  for (const [change, reset, label] of [
    ['SET @sourceBranchId=3;', 'SET @sourceBranchId=1;', 'wrong authorized source'],
    ["UPDATE dbo.Location SET TenantId='b' WHERE LegacyBranchId=1;", "UPDATE dbo.Location SET TenantId='a' WHERE LegacyBranchId=1;", 'wrong source tenant'],
    ['UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=11;', 'UPDATE dbo.TblCashMove SET IsReversed=0 WHERE ID=11;', 'source reversed'],
    ['UPDATE dbo.TblCashMove SET ReversalOfCashMoveId=20 WHERE ID=10;', 'UPDATE dbo.TblCashMove SET ReversalOfCashMoveId=NULL WHERE ID=10;', 'destination reversal'],
    ['UPDATE dbo.TblEmpBranchSettlement SET IsVoided=1;', 'UPDATE dbo.TblEmpBranchSettlement SET IsVoided=0;', 'voided header'],
    ['UPDATE dbo.TblEmpLedgerEntry SET RefID=61 WHERE ID=46;', 'UPDATE dbo.TblEmpLedgerEntry SET RefID=60 WHERE ID=46;', 'bad destination ledger reference'],
    ['UPDATE dbo.TblEmpLedgerEntry SET Amount=49 WHERE ID=45;', 'UPDATE dbo.TblEmpLedgerEntry SET Amount=50 WHERE ID=45;', 'source ledger amount differs'],
    ['UPDATE dbo.TblEmpBranchSettlement SET SourceCashMoveID=NULL, SourceLedgerEntryID=NULL;', '', 'origin-only header'],
  ]) console.log(`${change} INSERT @s ${settlement} IF EXISTS (SELECT 1 FROM @s) THROW 50006, '${label}', 1; ${reset}`);
  const origin = { settlementId: 14, sourceBranchId: 1 };
  let recordedReads = 0;
  const readRecorded = async () => { recordedReads++; return [{ ...origin, employeeId: 1, sourceLedgerId: 45, destLedgerId: 46 }]; };
  assert.equal(await readRecordedSettlementBeneficiary(actor, receipt, origin, titles, readRecorded, name), null);
  assert.equal(recordedReads, 0);
  assert.deepEqual(await readRecordedSettlementBeneficiary(grants, receipt, origin, titles, readRecorded, name), {
    role: 'beneficiary', displayName: 'Synthetic', from: 'Synthetic source', to: 'Synthetic destination',
    evidenceScope: 'recorded-settlement-beneficiary', label: 'المستفيد المسجّل في قيد التسوية', financialClassification: 'under-review',
  });
  assert.equal(await readRecordedSettlementBeneficiary(grants, receipt, origin, titles, async () => [], name), null);

  const recorded = scopedRecordedSettlementSql(where);
  console.log(`
DECLARE @settlementId bigint=14;
DECLARE @recorded TABLE (employeeId int, settlementId bigint, sourceBranchId int, sourceLedgerId int, destLedgerId int);
UPDATE dbo.TblCashMove SET ID=46466,GrandTolal=1277.05,invDate='20261205' WHERE ID=10;
UPDATE dbo.TblEmpBranchSettlement SET SettlementID=14,DestCashMoveID=46466,Amount=1277.05,SettlementDate='20261205';
UPDATE dbo.TblEmpLedgerEntry SET RefID=14,CashMoveID=NULL,Amount=1277.05,EntryDate='20261205';
SET @receiptId=46466; SET @receiptCents=127705; SET @dateFrom='20261205'; SET @dateTo='20261205';
INSERT @recorded ${recorded}
IF (SELECT COUNT(*) FROM @recorded WHERE employeeId=1 AND settlementId=14 AND sourceLedgerId=45 AND destLedgerId=46) <> 1
  THROW 50007, 'Recorded proof must not require otherwise unproven cash pair', 1;
DELETE FROM @recorded;
UPDATE dbo.TblCashMove SET ID=47318,GrandTolal=2368.33,invDate='20261220' WHERE ID=46466;
UPDATE dbo.TblEmpBranchSettlement SET SettlementID=15,DestCashMoveID=47318,Amount=2368.33,SettlementDate='20261220';
UPDATE dbo.TblEmpLedgerEntry SET RefID=15,Amount=2368.33,EntryDate='20261220';
SET @settlementId=15; SET @receiptId=47318; SET @receiptCents=236833; SET @dateFrom='20261220'; SET @dateTo='20261220';
INSERT @recorded ${recorded}
IF (SELECT COUNT(*) FROM @recorded WHERE employeeId=1 AND settlementId=15) <> 1 THROW 50007, 'Second exact recorded proof', 1;
DELETE FROM @recorded;
`);
  for (const [change, reset, title] of [
    ['UPDATE dbo.TblEmpLedgerEntry SET RefID=16 WHERE ID=45;', 'UPDATE dbo.TblEmpLedgerEntry SET RefID=15 WHERE ID=45;', 'no exact outgoing reference'],
    ['UPDATE dbo.TblEmpLedgerEntry SET IsVoided=1 WHERE ID=46;', 'UPDATE dbo.TblEmpLedgerEntry SET IsVoided=0 WHERE ID=46;', 'voided credit'],
    ['UPDATE dbo.TblEmpLedgerEntry SET EmpID=2 WHERE ID=45;', 'UPDATE dbo.TblEmpLedgerEntry SET EmpID=1 WHERE ID=45;', 'different employee'],
    ['UPDATE dbo.TblEmpLedgerEntry SET Amount=2368.32 WHERE ID=46;', 'UPDATE dbo.TblEmpLedgerEntry SET Amount=2368.33 WHERE ID=46;', 'wrong cents'],
    ["UPDATE dbo.TblEmpLedgerEntry SET EntryDate='20261221' WHERE ID=45;", "UPDATE dbo.TblEmpLedgerEntry SET EntryDate='20261220' WHERE ID=45;", 'wrong date'],
    ['UPDATE dbo.TblEmpLedgerEntry SET CashMoveID=11 WHERE ID=46;', 'UPDATE dbo.TblEmpLedgerEntry SET CashMoveID=NULL WHERE ID=46;', 'conflicting explicit cash link'],
    ['UPDATE dbo.TblEmpBranchSettlement SET SourceLedgerEntryID=47;', 'UPDATE dbo.TblEmpBranchSettlement SET SourceLedgerEntryID=NULL;', 'conflicting header ledger link'],
    ["INSERT dbo.TblEmpLedgerEntry VALUES(47,NULL,N'settlement',0,N'EmpBranchSettlement',15,N'credit',1,2,2368.33,'20261220');", 'DELETE dbo.TblEmpLedgerEntry WHERE ID=47;', 'ambiguous third ref'],
    ["INSERT dbo.TblEmpBranchSettlement VALUES (16,1,2,1,2368.33,N'cash_transfer','20261220',0,15,NULL,NULL,NULL,NULL);", 'DELETE dbo.TblEmpBranchSettlement WHERE SettlementID=16;', 'active reversal'],
    ['DELETE dbo.TblEmpLedgerEntry;', '', 'header only must remain anonymous'],
  ]) console.log(`${change} INSERT @recorded ${recorded} IF EXISTS (SELECT 1 FROM @recorded) THROW 50008, '${title}', 1; ${reset}`);
}
main().catch(error => { console.error(error); process.exit(1); });
