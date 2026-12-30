-- Queue ticket duration is an exact persisted value for strict member scheduling.
-- Add nullable metadata only. No default, no guessed historical duration, no data updates.
DECLARE @ownsTransaction bit=CASE WHEN @@TRANCOUNT=0 THEN 1 ELSE 0 END;
DECLARE @hadXactAbort bit=CASE WHEN (@@OPTIONS & 16384)=16384 THEN 1 ELSE 0 END;
DECLARE @hadNoCount bit=CASE WHEN (@@OPTIONS & 512)=512 THEN 1 ELSE 0 END;
SET NOCOUNT ON;
BEGIN TRY
  IF @ownsTransaction=1
  BEGIN
    SET XACT_ABORT ON;
    BEGIN TRANSACTION;
  END;
  IF OBJECT_ID(N'dbo.QueueTickets',N'U') IS NULL THROW 51711, 'QueueTickets table unavailable', 1;
  IF COL_LENGTH(N'dbo.QueueTickets',N'DurationMinutes') IS NULL
    ALTER TABLE dbo.QueueTickets ADD DurationMinutes int NULL;
  IF NOT EXISTS(
    SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id
    WHERE c.object_id=OBJECT_ID(N'dbo.QueueTickets',N'U') AND c.name=N'DurationMinutes'
      AND t.name=N'int' AND c.max_length=4 AND c.is_nullable=1 AND c.default_object_id=0 AND c.is_computed=0
      AND c.user_type_id=c.system_type_id
  ) THROW 51712, 'Queue duration schema incompatible', 1;
  IF @ownsTransaction=1 COMMIT TRANSACTION;
  IF @ownsTransaction=1 AND @hadXactAbort=0 SET XACT_ABORT OFF;
  IF @hadNoCount=0 SET NOCOUNT OFF;
END TRY
BEGIN CATCH
  IF @ownsTransaction=1 AND XACT_STATE()<>0 ROLLBACK TRANSACTION;
  IF @ownsTransaction=1 AND @hadXactAbort=0 SET XACT_ABORT OFF;
  IF @hadNoCount=0 SET NOCOUNT OFF;
  THROW;
END CATCH;
