SET XACT_ABORT ON;
IF DB_NAME() NOT IN (N'last132_agent', N'last132') THROW 51432, 'AGENT_TOOL_ACTOR_UNEXPECTED_DB', 1;
BEGIN TRANSACTION;

-- Who asked. Existing rows were written by the in-POS assistant, so they default to 'staff'.
IF COL_LENGTH('dbo.TblAgentToolAudit', 'Actor') IS NULL
  ALTER TABLE dbo.TblAgentToolAudit
    ADD Actor VARCHAR(16) NOT NULL CONSTRAINT DF_TblAgentToolAudit_Actor DEFAULT 'staff';

-- The service token label when Actor = 'instinct'. Never a secret: only the token's name.
IF COL_LENGTH('dbo.TblAgentToolAudit', 'ActorRef') IS NULL
  ALTER TABLE dbo.TblAgentToolAudit
    ADD ActorRef VARCHAR(64) NULL;

COMMIT TRANSACTION;
