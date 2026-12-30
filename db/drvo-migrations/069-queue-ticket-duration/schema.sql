-- Queue ticket duration is an exact persisted value for strict member scheduling.
-- Add nullable metadata only. No default, no guessed historical duration, no data updates.
SET NOCOUNT ON;
DECLARE @ownsTransaction bit=CASE WHEN @@TRANCOUNT=0 THEN 1 ELSE 0 END;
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
