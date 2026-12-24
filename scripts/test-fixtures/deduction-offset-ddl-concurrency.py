"""Generate disposable SQL batches around the exact canonical replay query."""
from pathlib import Path
import re
import sys

out = Path(sys.argv[1])
source = Path("src/lib/treasury/deductionReplaySql.ts").read_text()
query = re.search(r"DEDUCTION_REPLAY_SQL = `([^`]+)`", source).group(1)
assert "UPDLOCK,HOLDLOCK" in query and "${" not in query and "@" in query

def start(request):
    return f"""
IF DB_NAME() <> N'CasherDeductionDdlSmoke' THROW 51090,'Not a disposable database',1;
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
DECLARE @tenantId uniqueidentifier='da1bbe10-94ab-42b3-88bf-76dd0905b201',
        @requestKey uniqueidentifier='{request}', @hash char(64)=REPLICATE('b',64);
CREATE TABLE #Replay(CommandHash char(64),BranchId int,OutCashMoveId int,ExpenseInvId int,IncomeInvId int,ReceiptDate char(10),ReceiptTime nvarchar(50));
BEGIN TRAN;
INSERT INTO #Replay
{query}
"""

def fixture(cash, debit):
    return f"""
INSERT dbo.TblCashMove OUTPUT INSERTED.ID VALUES
 ({cash},{9000+cash},7,4,N'مصروفات',N'out',8,9,'20261221',3,25.75,0,NULL,N'12.00'),
 ({cash+1},{9001+cash},7,5,N'ايرادات',N'in',8,9,'20261221',3,25.75,0,NULL,N'12.00');
INSERT dbo.TblEmpLedgerEntry OUTPUT INSERTED.ID
 VALUES({debit},2,{cash},7,N'deduction',N'debit',0,25.75,N'TblCashMove',{cash},'20261221');
INSERT dbo.TreasuryDeductionOffsetLink
 (TenantId,BranchId,OutCashMoveId,InCashMoveId,DeductionLedgerEntryId,CreatedByUserId,RequestKey,CommandHash)
 VALUES(@tenantId,7,{cash},{cash+1},{debit},1,@requestKey,@hash);
"""

concurrent = "da1bbe10-94ab-42b3-88bf-76dd0905b301"
(out / "writer.sql").write_text(start(concurrent) + """
IF EXISTS(SELECT 1 FROM #Replay) THROW 51095,'Writer unexpectedly saw a previous command',1;
RAISERROR('replay-writer-lock-held',0,1) WITH NOWAIT;
WAITFOR DELAY '00:00:08';
""" + fixture(301, 401) + """
COMMIT;
PRINT 'Synthetic first writer committed.';
""")
(out / "retry.sql").write_text(start(concurrent) + """
IF NOT EXISTS (SELECT 1 FROM #Replay WHERE BranchId=7 AND OutCashMoveId=301
   AND ExpenseInvId=9301 AND IncomeInvId=9302 AND CommandHash=@hash)
  THROW 51095,'Concurrent retry did not retrieve the original command',1;
IF (SELECT COUNT(*) FROM dbo.TreasuryDeductionOffsetLink WHERE TenantId=@tenantId AND RequestKey=@requestKey) <> 1
  THROW 51095,'Concurrent replay duplicated the command',1;
COMMIT;
PRINT 'Concurrent replay recovered the original command.';
""")
rollback = "da1bbe10-94ab-42b3-88bf-76dd0905b501"
(out / "rollback.sql").write_text(start(rollback) + """
IF EXISTS(SELECT 1 FROM #Replay) THROW 51095,'Rollback fixture unexpectedly exists',1;
BEGIN TRY
""" + fixture(501, 601) + """
  THROW 51096,'Intentional rollback after both cash legs, debit and link',1;
END TRY BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK;
  IF ERROR_NUMBER()<>51096 THROW;
END CATCH;
IF EXISTS(SELECT 1 FROM dbo.TreasuryDeductionOffsetLink WHERE RequestKey=@requestKey)
   OR EXISTS(SELECT 1 FROM dbo.TreasuryDeductionOffsetLeg WHERE CashMoveId IN(501,502))
   OR EXISTS(SELECT 1 FROM dbo.TblCashMove WHERE ID IN(501,502))
   OR EXISTS(SELECT 1 FROM dbo.TblEmpLedgerEntry WHERE ID=601)
  THROW 51095,'Rollback left synthetic accounting rows',1;
BEGIN TRY
  DELETE dbo.TblEmpLedgerEntry WHERE ID=401;
  THROW 51095,'Linked proof debit deletion succeeded',1;
END TRY BEGIN CATCH
  IF ERROR_NUMBER()<>547 THROW;
END CATCH;
BEGIN TRY
  DELETE dbo.TblCashMove WHERE ID=302;
  THROW 51095,'Linked cash leg deletion succeeded',1;
END TRY BEGIN CATCH
  IF ERROR_NUMBER()<>547 THROW;
END CATCH;
UPDATE dbo.TblCashMove SET GrandTolal=25.00 OUTPUT INSERTED.ID WHERE ID=107;
DELETE dbo.TblCashMove OUTPUT DELETED.ID WHERE ID=108;
IF NOT EXISTS(SELECT 1 FROM dbo.TblCashMove WHERE ID=107 AND GrandTolal=25) OR EXISTS(SELECT 1 FROM dbo.TblCashMove WHERE ID=108)
  THROW 51095,'An ordinary unlinked mutation failed',1;
PRINT 'Forced rollback was clean; linked foreign keys and ordinary OUTPUT checked.';
""")
