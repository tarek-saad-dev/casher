import { scopedInternalTransferTotalsSql } from '../../src/lib/treasury/dailyPresentedTransfers';
import { setCashMoveReversalColumnsCacheForTests } from '../../src/lib/treasury/liveCashMoveSql';

setCashMoveReversalColumnsCacheForTests(true);
const query = scopedInternalTransferTotalsSql('cm.BranchID = @branchId AND cm.invDate = @day AND cm.ID <> @excludedId');
console.log(`
CREATE TABLE dbo.Location(LegacyBranchId int, TenantId varchar(4));
CREATE TABLE dbo.TblShiftMove(ID int);
CREATE TABLE dbo.TblCashMove (ID int, BranchID int, invDate date, BusinessDayID int, ShiftMoveID int,
  PaymentMethodID int, GrandTolal decimal(18,2), inOut nvarchar(3), invType nvarchar(10), IsReversed bit, ReversalOfCashMoveId int);
CREATE TABLE dbo.TreasuryMovementRegistry (Id int,TenantId varchar(4),TransferGroupKey nvarchar(60),CashMoveId int,Kind nvarchar(20),
  SourceRef nvarchar(60),IdempotencyKey nvarchar(80));
INSERT dbo.Location VALUES (1,'a'),(2,'a');
INSERT dbo.TblShiftMove VALUES(15);
INSERT dbo.TblCashMove VALUES (1,1,'20261221',10,15,3,50,N'in',N'ايرادات',0,NULL),
  (2,1,'20261221',10,15,4,50,N'out',N'مصروفات',0,NULL),
  (3,1,'20261221',10,15,3,50,N'in',N'ايرادات',0,NULL),
  (4,1,'20261221',10,15,4,50,N'out',N'مصروفات',0,NULL);
INSERT dbo.TreasuryMovementRegistry VALUES
  (101,'a',N'treasury.transfer:1:abc',1,N'transfer_in',N'treasury.transfer:1:abc',N'treasury.transfer:1:abc:in'),
  (102,'a',N'treasury.transfer:1:abc',2,N'transfer_out',N'treasury.transfer:1:abc',N'treasury.transfer:1:abc:out');
DECLARE @branchId int=1,@day date='20261221',@excludedId int=0;
DECLARE @r TABLE (transferIn decimal(18,2),transferOut decimal(18,2));
INSERT @r EXEC sp_executesql N'${query.replace(/'/g,"''")}', N'@branchId int,@day date,@excludedId int', @branchId,@day,@excludedId;
IF NOT EXISTS (SELECT 1 FROM @r WHERE transferIn=50 AND transferOut=50) THROW 50001, 'Only the pair should be excluded', 1;
DELETE FROM @r;
`);
for (const [change, restore, reason] of [
  ['SET @excludedId=2;', 'SET @excludedId=0;', 'one member outside same scope'],
  ["UPDATE dbo.TblCashMove SET invDate='20261222' WHERE ID=2;", "UPDATE dbo.TblCashMove SET invDate='20261221' WHERE ID=2;", 'other day'],
  ['UPDATE dbo.TblCashMove SET BranchID=2 WHERE ID=2;', 'UPDATE dbo.TblCashMove SET BranchID=1 WHERE ID=2;', 'other branch'],
  ['UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=2;', 'UPDATE dbo.TblCashMove SET IsReversed=0 WHERE ID=2;', 'reversed leg'],
  ["INSERT dbo.TreasuryMovementRegistry VALUES(103,'a',N'treasury.transfer:1:abc',3,N'transfer_in',N'treasury.transfer:1:abc',N'treasury.transfer:1:abc:in');",
    'DELETE dbo.TreasuryMovementRegistry WHERE Id=103;', 'third registry leg'],
  ["INSERT dbo.TreasuryMovementRegistry VALUES(103,'a',N'another',1,N'transfer_in',N'another',N'another');",
    'DELETE dbo.TreasuryMovementRegistry WHERE Id=103;', 'repeated receipt link'],
]) {
  console.log(`${change}
  INSERT @r EXEC sp_executesql N'${query.replace(/'/g,"''")}', N'@branchId int,@day date,@excludedId int', @branchId,@day,@excludedId;
  IF EXISTS(SELECT 1 FROM @r WHERE ISNULL(transferIn,0) <> 0 OR ISNULL(transferOut,0) <> 0) THROW 50002, '${reason}', 1;
  DELETE FROM @r; ${restore}`);
}
