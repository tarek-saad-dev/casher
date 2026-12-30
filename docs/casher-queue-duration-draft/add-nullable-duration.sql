-- SOURCE-ONLY DRAFT. Not in migration registry; no production execution.
-- Execute only inside a separately reviewed migration transaction.
-- Never fill historical durations or add a default.
IF @@TRANCOUNT = 0 THROW 51710, 'Queue duration schema change requires migration transaction', 1;
IF OBJECT_ID(N'dbo.QueueTickets',N'U') IS NULL THROW 51711, 'QueueTickets table unavailable', 1;
IF COL_LENGTH(N'dbo.QueueTickets',N'DurationMinutes') IS NULL
  ALTER TABLE dbo.QueueTickets ADD DurationMinutes int NULL;
IF NOT EXISTS(
  SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id
  WHERE c.object_id=OBJECT_ID(N'dbo.QueueTickets',N'U') AND c.name=N'DurationMinutes'
    AND t.name=N'int' AND c.max_length=4 AND c.is_nullable=1 AND c.default_object_id=0 AND c.is_computed=0
    AND c.user_type_id=c.system_type_id
) THROW 51712, 'Queue duration schema incompatible', 1;
