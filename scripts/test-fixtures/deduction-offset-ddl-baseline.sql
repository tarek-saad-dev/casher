IF DB_NAME() <> N'CasherDeductionDdlSmoke' THROW 51090, 'Refusing non-disposable database', 1;
CREATE TABLE dbo.Location(TenantId uniqueidentifier, LegacyBranchId int, PRIMARY KEY(TenantId,LegacyBranchId));
CREATE TABLE dbo.TblEmp(EmpID int PRIMARY KEY, TenantId uniqueidentifier NOT NULL);
CREATE TABLE dbo.TblPaymentMethods(PaymentID int PRIMARY KEY, TenantId uniqueidentifier NOT NULL);
CREATE TABLE dbo.TblExpINCat(ExpINID int PRIMARY KEY,TenantId uniqueidentifier NOT NULL,CatName nvarchar(100),ExpINType nvarchar(20));
CREATE TABLE dbo.TblExpCatEmpMap(EmpID int,ExpINID int,IsActive bit,TxnKind nvarchar(30));
CREATE TABLE dbo.TblCashMove(ID int PRIMARY KEY,invID int NOT NULL,BranchID int,ExpINID int,invType nvarchar(20),inOut nvarchar(3),
  BusinessDayID int,ShiftMoveID int,invDate date,PaymentMethodID int,GrandTolal decimal(12,2),IsReversed bit,ReversalOfCashMoveId int NULL,invTime nvarchar(50));
CREATE TABLE dbo.TblEmpLedgerEntry(ID int PRIMARY KEY,EmpID int,CashMoveID int,BranchID int,EntryReason nvarchar(30),
  EntryDirection nvarchar(10),IsVoided bit,Amount decimal(12,2),RefType nvarchar(30),RefID int,EntryDate date);
DECLARE @tenant uniqueidentifier='da1bbe10-94ab-42b3-88bf-76dd0905b201';
INSERT INTO dbo.Location VALUES(@tenant,7);
INSERT INTO dbo.TblEmp VALUES(2,@tenant);
INSERT INTO dbo.TblPaymentMethods VALUES(3,@tenant);
INSERT INTO dbo.TblExpINCat VALUES(4,@tenant,N'سلفة',N'مصروفات'),(5,@tenant,N'معادلة',N'ايرادات');
INSERT INTO dbo.TblExpCatEmpMap VALUES(2,4,1,N'advance');
INSERT INTO dbo.TblCashMove
SELECT id,9000+id,7,CASE WHEN id%2=1 THEN 4 ELSE 5 END,CASE WHEN id%2=1 THEN N'مصروفات' ELSE N'ايرادات' END,
 CASE WHEN id%2=1 THEN N'out' ELSE N'in' END,8,9,'20261221',3,25.75,0,NULL,N'12.00'
FROM (VALUES(101),(102),(103),(104),(105),(106),(107),(108)) ids(id);
INSERT INTO dbo.TblEmpLedgerEntry
SELECT ledger,2,cash,7,N'deduction',N'debit',voided,25.75,N'TblCashMove',cash,'20261221'
FROM (VALUES(201,101,0),(202,103,1),(203,105,0),(204,107,0)) fixture(ledger,cash,voided);

INSERT dbo.TblEmpLedgerEntry VALUES(205,2,107,7,N'advance',N'debit',0,25.75,N'TblCashMove',107,'20261221');
