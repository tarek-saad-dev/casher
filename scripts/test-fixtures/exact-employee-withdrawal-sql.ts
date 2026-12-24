import { exactEmployeeWithdrawalDebitSql, exactEmployeeWithdrawalMappingSql } from '../../src/lib/hr/exactEmployeeWithdrawalSql';
import { setCashMoveReversalColumnsCacheForTests } from '../../src/lib/treasury/liveCashMoveSql';
setCashMoveReversalColumnsCacheForTests(true);
const mapping = exactEmployeeWithdrawalMappingSql(true);
const debit = exactEmployeeWithdrawalDebitSql();
console.log(`
CREATE TABLE dbo.TblExpCatEmpMap(ExpINID int,EmpID int,TxnKind nvarchar(20),IsActive bit);
CREATE TABLE dbo.TblExpINCat(ExpINID int,TenantId uniqueidentifier,ExpINType nvarchar(20));
CREATE TABLE dbo.TblEmp(EmpID int,TenantId uniqueidentifier,EmpName nvarchar(40));
CREATE TABLE dbo.TblCashMove(ID int,BranchID int,ExpINID int,PaymentMethodID int,GrandTolal decimal(12,2),inOut nvarchar(5),invType nvarchar(20),invDate date,IsReversed bit,ReversalOfCashMoveId int);
CREATE TABLE dbo.TblEmpLedgerEntry(ID int,CashMoveID int,EmpID int,BranchID int,Amount decimal(12,2),EntryDate date,IsVoided bit,EntryReason nvarchar(20),EntryDirection nvarchar(10),RefType nvarchar(20),RefID int);
DECLARE @tenantId uniqueidentifier='00000000-0000-0000-0000-000000000001', @employeeId int=12,
 @cashMoveId int=70,@branchId int=7,@categoryId int=35,@methodId int=4,@amount decimal(12,2)=100.50;
DECLARE @m table(categoryId int,employeeName nvarchar(40)); DECLARE @d table(ID int);
INSERT dbo.TblEmp VALUES (12,@tenantId,N'Synthetic employee'),(13,@tenantId,N'Other employee');
INSERT dbo.TblExpINCat VALUES (35,@tenantId,N'مصروفات'),(36,@tenantId,N'مصروفات');
INSERT dbo.TblExpCatEmpMap VALUES(35,12,N'advance',1);
INSERT dbo.TblCashMove VALUES (70,7,35,4,100.50,N'out',N'مصروفات','20261223',0,NULL);
INSERT dbo.TblEmpLedgerEntry VALUES (90,70,12,7,100.50,'20261223',0,N'advance',N'debit',N'TblCashMove',70);
BEGIN TRAN;
INSERT @m ${mapping}
INSERT @d ${debit}
IF (SELECT COUNT(*) FROM @m WHERE categoryId=35) <> 1 OR (SELECT COUNT(*) FROM @d WHERE ID=90) <> 1 THROW 50001,'Exact pair missing',1;
COMMIT;
DELETE FROM @m; DELETE FROM @d;
`);
for(const [change, q, table, reset, label] of [
 ["INSERT dbo.TblExpCatEmpMap VALUES (36,12,N'advance',1);",mapping,'m','DELETE dbo.TblExpCatEmpMap WHERE ExpINID=36;','two categories'],
 ["INSERT dbo.TblExpCatEmpMap VALUES (35,13,N'advance',1);",mapping,'m','DELETE dbo.TblExpCatEmpMap WHERE EmpID=13;','ambiguous shared category'],
 ['UPDATE dbo.TblExpCatEmpMap SET IsActive=0;',mapping,'m','UPDATE dbo.TblExpCatEmpMap SET IsActive=1;','disabled mapping'],
 ['UPDATE dbo.TblEmpLedgerEntry SET EmpID=13;',debit,'d','UPDATE dbo.TblEmpLedgerEntry SET EmpID=12;','other employee'],
 ['UPDATE dbo.TblEmpLedgerEntry SET RefID=71;',debit,'d','UPDATE dbo.TblEmpLedgerEntry SET RefID=70;','wrong link'],
 ['UPDATE dbo.TblCashMove SET BranchID=8;',debit,'d','UPDATE dbo.TblCashMove SET BranchID=7;','stale branch'],
 ['UPDATE dbo.TblCashMove SET IsReversed=1;',debit,'d','UPDATE dbo.TblCashMove SET IsReversed=0;','reversed cash'],
 ['UPDATE dbo.TblEmpLedgerEntry SET Amount=100.49;',debit,'d','UPDATE dbo.TblEmpLedgerEntry SET Amount=100.50;','links must match equal cents'],
 ['DELETE dbo.TblEmpLedgerEntry;',debit,'d','','no cash-only acceptance'],
]) console.log(`${change} INSERT @${table} ${q} IF EXISTS(SELECT 1 FROM @${table}) THROW 50002,'${label}',1; ${reset}`);
