SET XACT_ABORT ON;
IF DB_NAME() NOT IN (N'last132_agent',N'last132') THROW 51500,'PARTNER_OVERRIDE_UNEXPECTED_DB',1;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.PartnerOverrideMonth',N'U') IS NULL
CREATE TABLE dbo.PartnerOverrideMonth(
 TenantId UNIQUEIDENTIFIER NOT NULL,
 BranchId INT NOT NULL,
 MonthKey CHAR(7) NOT NULL,
 Payload NVARCHAR(MAX) NOT NULL,
 Revision CHAR(64) NOT NULL,
 UpdatedAtUtc DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_PartnerOverrideMonth PRIMARY KEY(TenantId,BranchId,MonthKey),
 CONSTRAINT FK_PartnerOverrideMonth_Tenant FOREIGN KEY(TenantId) REFERENCES dbo.Tenant(TenantId),
 CONSTRAINT FK_PartnerOverrideMonth_Branch FOREIGN KEY(BranchId) REFERENCES dbo.TblBranch(BranchID),
 CONSTRAINT CK_PartnerOverrideMonth_Json CHECK(ISJSON(Payload)=1),
 CONSTRAINT CK_PartnerOverrideMonth_Period CHECK(MonthKey LIKE '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND RIGHT(MonthKey,2) BETWEEN '01' AND '12')
);
IF OBJECT_ID(N'dbo.PartnerOverrideAudit',N'U') IS NULL
CREATE TABLE dbo.PartnerOverrideAudit(
 AuditId BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
 TenantId UNIQUEIDENTIFIER NOT NULL, BranchId INT NOT NULL, MonthKey CHAR(7) NOT NULL,
 BeforePayload NVARCHAR(MAX) NOT NULL, AfterPayload NVARCHAR(MAX) NOT NULL,
 BeforeRevision CHAR(64) NOT NULL, AfterRevision CHAR(64) NOT NULL,
 ActorUserId INT NULL, ActionCode VARCHAR(12) NOT NULL,
 Reason NVARCHAR(250) NOT NULL,
 CreatedAtUtc DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
 CONSTRAINT FK_PartnerOverrideAudit_Month FOREIGN KEY(TenantId,BranchId,MonthKey) REFERENCES dbo.PartnerOverrideMonth(TenantId,BranchId,MonthKey),
 CONSTRAINT CK_PartnerOverrideAudit_Action CHECK((ActionCode='IMPORT' AND ActorUserId IS NULL) OR (ActionCode='SAVE' AND ActorUserId>0)),
 CONSTRAINT CK_PartnerOverrideAudit_Json CHECK(ISJSON(BeforePayload)=1 AND ISJSON(AfterPayload)=1)
);
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.PartnerOverrideAudit') AND name=N'IX_PartnerOverrideAudit_Month')
 CREATE INDEX IX_PartnerOverrideAudit_Month ON dbo.PartnerOverrideAudit(TenantId,BranchId,MonthKey,AuditId DESC);
IF OBJECT_ID(N'dbo.PartnerOverrideCutover',N'U') IS NULL
CREATE TABLE dbo.PartnerOverrideCutover(
 Id TINYINT NOT NULL PRIMARY KEY CHECK(Id=1),
 SourceHash CHAR(64) NOT NULL, ImportedMonths INT NOT NULL CHECK(ImportedMonths>=0),
 BackupReference NVARCHAR(250) NOT NULL, ImportedAtUtc DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME()
);
COMMIT;
GO
CREATE OR ALTER TRIGGER dbo.TR_PartnerOverrideAudit_Immutable ON dbo.PartnerOverrideAudit
AFTER UPDATE, DELETE AS
BEGIN
 SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted) THROW 51501,'PARTNER_OVERRIDE_AUDIT_IMMUTABLE',1;
END;
GO
CREATE OR ALTER TRIGGER dbo.TR_PartnerOverrideMonth_NoDelete ON dbo.PartnerOverrideMonth
AFTER DELETE AS
BEGIN
 SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted) THROW 51502,'PARTNER_OVERRIDE_MONTH_DELETE_FORBIDDEN',1;
END;
GO
CREATE OR ALTER TRIGGER dbo.TR_PartnerOverrideCutover_Immutable ON dbo.PartnerOverrideCutover
AFTER UPDATE, DELETE AS
BEGIN
 SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM deleted) THROW 51503,'PARTNER_OVERRIDE_CUTOVER_IMMUTABLE',1;
END;
