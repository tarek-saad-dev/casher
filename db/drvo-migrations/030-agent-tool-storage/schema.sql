SET XACT_ABORT ON;
IF DB_NAME() NOT IN (N'last132_agent', N'last132') THROW 51431, 'AGENT_TOOL_STORAGE_UNEXPECTED_DB', 1;
BEGIN TRANSACTION;

IF OBJECT_ID(N'dbo.TblAgentToolAudit', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblAgentToolAudit (
    AuditId         UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_TblAgentToolAudit PRIMARY KEY,
    ContractVersion INT              NOT NULL,
    CatalogVersion  INT              NOT NULL,
    CreatedAtUtc    DATETIME2(3)     NOT NULL CONSTRAINT DF_TblAgentToolAudit_CreatedAt DEFAULT SYSUTCDATETIME(),
    ToolName        VARCHAR(64)      NOT NULL,
    Status          VARCHAR(16)      NOT NULL,
    HttpStatus      SMALLINT         NULL,
    ErrorCode       VARCHAR(64)      NULL,
    ArgsHash        CHAR(64)         NOT NULL,
    DurationMs      INT              NOT NULL,
    UserId          INT              NULL,
    TenantId        UNIQUEIDENTIFIER NULL,
    BranchId        INT              NULL,
    RequestId       VARCHAR(128)     NULL,
    CONSTRAINT CK_TblAgentToolAudit_Status CHECK (Status IN ('success','denied','error','invalid_input','unknown_tool','disabled','rate_limited')),
    CONSTRAINT CK_TblAgentToolAudit_ArgsHash CHECK (ArgsHash NOT LIKE '%[^0-9a-f]%'),
    CONSTRAINT CK_TblAgentToolAudit_Duration CHECK (DurationMs >= 0)
  );
END;

IF OBJECT_ID(N'dbo.TblBotEscalation', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblBotEscalation (
    EscalationId    UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_TblBotEscalation PRIMARY KEY,
    ContractVersion INT              NOT NULL,
    CreatedAtUtc    DATETIME2(3)     NOT NULL CONSTRAINT DF_TblBotEscalation_CreatedAt DEFAULT SYSUTCDATETIME(),
    Reason          VARCHAR(32)      NOT NULL,
    Tag             NVARCHAR(256)    NOT NULL,
    Requested       NVARCHAR(512)    NULL,
    Refusal         NVARCHAR(1000)   NULL,
    Screen          NVARCHAR(200)    NULL,
    UserId          INT              NULL,
    TenantId        UNIQUEIDENTIFIER NULL,
    BranchId        INT              NULL,
    TurnId          VARCHAR(64)      NULL,
    RequestId       VARCHAR(128)     NULL,
    Attempted       NVARCHAR(MAX)    NOT NULL,
    TicketRef       VARCHAR(64)      NULL,
    Status          VARCHAR(24)      NOT NULL CONSTRAINT DF_TblBotEscalation_Status DEFAULT 'open',
    CONSTRAINT CK_TblBotEscalation_Reason CHECK (Reason IN ('no_tool','permission_denied','invalid_input','route_error','turn_limit','unsupported_write')),
    CONSTRAINT CK_TblBotEscalation_Status CHECK (Status IN ('open','taken','closed')),
    CONSTRAINT CK_TblBotEscalation_Attempted CHECK (ISJSON(Attempted) = 1)
  );
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_TblAgentToolAudit_CreatedAt' AND object_id = OBJECT_ID(N'dbo.TblAgentToolAudit'))
  CREATE INDEX IX_TblAgentToolAudit_CreatedAt ON dbo.TblAgentToolAudit (CreatedAtUtc DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_TblAgentToolAudit_Tenant_CreatedAt' AND object_id = OBJECT_ID(N'dbo.TblAgentToolAudit'))
  CREATE INDEX IX_TblAgentToolAudit_Tenant_CreatedAt ON dbo.TblAgentToolAudit (TenantId, CreatedAtUtc DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_TblAgentToolAudit_Tool_CreatedAt' AND object_id = OBJECT_ID(N'dbo.TblAgentToolAudit'))
  CREATE INDEX IX_TblAgentToolAudit_Tool_CreatedAt ON dbo.TblAgentToolAudit (ToolName, CreatedAtUtc DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_TblBotEscalation_Status_CreatedAt' AND object_id = OBJECT_ID(N'dbo.TblBotEscalation'))
  CREATE INDEX IX_TblBotEscalation_Status_CreatedAt ON dbo.TblBotEscalation (Status, CreatedAtUtc DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_TblBotEscalation_Tag_CreatedAt' AND object_id = OBJECT_ID(N'dbo.TblBotEscalation'))
  CREATE INDEX IX_TblBotEscalation_Tag_CreatedAt ON dbo.TblBotEscalation (Tag, CreatedAtUtc DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_TblBotEscalation_Tenant_CreatedAt' AND object_id = OBJECT_ID(N'dbo.TblBotEscalation'))
  CREATE INDEX IX_TblBotEscalation_Tenant_CreatedAt ON dbo.TblBotEscalation (TenantId, CreatedAtUtc DESC);

COMMIT TRANSACTION;
