SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
-- A further cancellation and replacement must preserve both prior rows.
BEGIN TRANSACTION;
UPDATE dbo.TblBranchExceptionalHours SET IsActive=0,CancelledAt=SYSUTCDATETIME()
WHERE BranchID=1 AND BusinessDate='20261227' AND IsActive=1;
INSERT dbo.TblBranchExceptionalHours (BranchID,BusinessDate,IsClosed,ReasonText)
VALUES (1,'20261227',1,N'Replacement exception');
COMMIT TRANSACTION;
IF (SELECT COUNT(*) FROM dbo.TblBranchExceptionalHours WHERE BranchID=1 AND BusinessDate='20261227' AND IsActive=0)<>2
 OR (SELECT COUNT(*) FROM dbo.TblBranchExceptionalHours WHERE BranchID=1 AND BusinessDate='20261227' AND IsActive=1)<>1
 OR (SELECT COUNT(*) FROM dbo.TblBranchExceptionalHours WHERE BranchID=2 AND BusinessDate='20261227' AND IsActive=1)<>1
 THROW 51004, 'Legacy compatibility: prior rows and peer branch not preserved', 1;
SELECT 'PASS: legacy table supports repeated cancellation with all history intact' AS result;
