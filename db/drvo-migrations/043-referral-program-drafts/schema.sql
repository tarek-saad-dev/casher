-- Immutable draft snapshots only. No publication or financial mutation.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.ReferralProgramDraftVersion',N'U') IS NULL
BEGIN
    CREATE TABLE dbo.ReferralProgramDraftVersion (
        TenantId UNIQUEIDENTIFIER NOT NULL,
        ProgramId UNIQUEIDENTIFIER NOT NULL,
        Version INT NOT NULL,
        Name NVARCHAR(120) NOT NULL,
        RulesJson NVARCHAR(MAX) NOT NULL,
        CreatedByUserId INT NOT NULL,
        CreatedAtUtc DATETIME2(3) NOT NULL CONSTRAINT DF_ReferralProgramDraft_Created DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_ReferralProgramDraftVersion PRIMARY KEY(TenantId,ProgramId,Version),
        CONSTRAINT FK_ReferralProgramDraft_Tenant FOREIGN KEY(TenantId) REFERENCES dbo.Tenant(TenantId),
        CONSTRAINT CK_ReferralProgramDraft_Version CHECK(Version BETWEEN 1 AND 10000),
        CONSTRAINT CK_ReferralProgramDraft_Actor CHECK(CreatedByUserId>0),
        CONSTRAINT CK_ReferralProgramDraft_Rules CHECK(ISJSON(RulesJson)=1 AND DATALENGTH(RulesJson)<=65536),
        CONSTRAINT CK_ReferralProgramDraft_Name CHECK(LEN(Name)>0)
    );
END;
GO
