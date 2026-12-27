SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
-- A further cancellation and replacement must preserve both prior rows.
SET XACT_ABORT ON;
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
IF NOT EXISTS (SELECT 1 FROM dbo.TblBranchExceptionalHours WHERE ExceptionID=1 AND ReasonText=N'First retired exception' AND IsActive=0)
 OR NOT EXISTS (SELECT 1 FROM dbo.TblBranchExceptionalHours WHERE ExceptionID=2 AND ReasonText=N'Current exception' AND IsActive=0)
 OR NOT EXISTS (SELECT 1 FROM dbo.TblBranchExceptionalHours WHERE ExceptionID=3 AND ReasonText=N'Other branch exception' AND IsActive=1)
 THROW 51007, 'Original exception identities or details changed', 1;
-- Duplicate active insertion must fail under the replacement index.
DECLARE @duplicateRejected bit=0;
BEGIN TRY
 INSERT dbo.TblBranchExceptionalHours(BranchID,BusinessDate,IsClosed,ReasonText) VALUES(1,'20261227',1,N'Duplicate active');
END TRY
BEGIN CATCH
 IF ERROR_NUMBER() IN (2601,2627) SET @duplicateRejected=1;
 ELSE THROW;
END CATCH;
IF @duplicateRejected=0 THROW 51008, 'Duplicate active exception was accepted', 1;
SELECT 'PASS: legacy table supports repeated cancellation with all history intact' AS result;
