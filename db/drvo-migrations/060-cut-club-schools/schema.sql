-- CUT CLUB schools and universities: students join their school, the cashier checks the
-- student card, and the school's discount grows with its active members.
-- Additive only; re-runnable. Nothing reads these tables until CUT_CLUB_SCHOOLS_ENABLED is on.
-- No existing table, customer, balance, tier or invoice is changed.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.CutClubSchool',N'U') IS NULL
CREATE TABLE dbo.CutClubSchool(
 SchoolID INT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 Kind NVARCHAR(10) NOT NULL,
 NameAr NVARCHAR(120) NOT NULL,
 NameKey NVARCHAR(160) NOT NULL,
 Aliases NVARCHAR(500) NULL,
 Status NVARCHAR(10) NOT NULL CONSTRAINT DF_CutClubSchool_Status DEFAULT(N'PENDING'),
 MergedIntoID INT NULL,
 RequestedByClientID INT NULL,
 MaxLevelReached TINYINT NOT NULL CONSTRAINT DF_CutClubSchool_MaxLevel DEFAULT(0),
 CreatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_CutClubSchool_Created DEFAULT SYSUTCDATETIME(),
 UpdatedByUserID INT NULL,
 UpdatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_CutClubSchool_Updated DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_CutClubSchool PRIMARY KEY CLUSTERED(SchoolID),
 CONSTRAINT CK_CutClubSchool_Kind CHECK(Kind IN(N'SCHOOL',N'UNIVERSITY')),
 CONSTRAINT CK_CutClubSchool_Status CHECK(Status IN(N'PENDING',N'ACTIVE',N'DISABLED',N'MERGED')),
 CONSTRAINT CK_CutClubSchool_Merged CHECK((Status=N'MERGED' AND MergedIntoID IS NOT NULL) OR (Status<>N'MERGED' AND MergedIntoID IS NULL))
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchool') AND name=N'UX_CutClubSchool_Name')
 CREATE UNIQUE INDEX UX_CutClubSchool_Name ON dbo.CutClubSchool(TenantId,Kind,NameKey) WHERE Status<>N'MERGED';
GO
IF OBJECT_ID(N'dbo.CutClubSchoolMember',N'U') IS NULL
CREATE TABLE dbo.CutClubSchoolMember(
 MemberID INT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 ClientID INT NOT NULL,
 SchoolID INT NOT NULL,
 Status NVARCHAR(10) NOT NULL CONSTRAINT DF_CutClubSchoolMember_Status DEFAULT(N'PENDING'),
 CardHash CHAR(64) NULL,
 RequestedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_CutClubSchoolMember_Requested DEFAULT SYSUTCDATETIME(),
 VerifiedAtUtc DATETIME2(0) NULL,
 VerifiedByUserID INT NULL,
 VerifiedBranchID INT NULL,
 ExpiresOn DATE NULL,
 EndedAtUtc DATETIME2(0) NULL,
 EndReason NVARCHAR(40) NULL,
 UpdatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_CutClubSchoolMember_Updated DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_CutClubSchoolMember PRIMARY KEY CLUSTERED(MemberID),
 CONSTRAINT FK_CutClubSchoolMember_School FOREIGN KEY(SchoolID) REFERENCES dbo.CutClubSchool(SchoolID),
 CONSTRAINT CK_CutClubSchoolMember_Status CHECK(Status IN(N'PENDING',N'VERIFIED',N'ENDED')),
 CONSTRAINT CK_CutClubSchoolMember_Verified CHECK(Status<>N'VERIFIED' OR (CardHash IS NOT NULL AND VerifiedAtUtc IS NOT NULL AND ExpiresOn IS NOT NULL))
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolMember') AND name=N'UX_CutClubSchoolMember_Client')
 CREATE UNIQUE INDEX UX_CutClubSchoolMember_Client ON dbo.CutClubSchoolMember(TenantId,ClientID) WHERE Status IN(N'PENDING',N'VERIFIED');
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolMember') AND name=N'UX_CutClubSchoolMember_Card')
 CREATE UNIQUE INDEX UX_CutClubSchoolMember_Card ON dbo.CutClubSchoolMember(TenantId,CardHash) WHERE Status=N'VERIFIED';
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolMember') AND name=N'IX_CutClubSchoolMember_School')
 CREATE INDEX IX_CutClubSchoolMember_School ON dbo.CutClubSchoolMember(TenantId,SchoolID,Status) INCLUDE(ClientID,ExpiresOn,VerifiedAtUtc,VerifiedByUserID);
GO
IF OBJECT_ID(N'dbo.CutClubSchoolDiscountUse',N'U') IS NULL
CREATE TABLE dbo.CutClubSchoolDiscountUse(
 UseID BIGINT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 ClientID INT NOT NULL,
 SchoolID INT NOT NULL,
 DayCairo DATE NOT NULL,
 ProID INT NOT NULL,
 ListPrice DECIMAL(10,2) NOT NULL,
 DiscountAmount DECIMAL(10,2) NOT NULL,
 PercentApplied DECIMAL(5,2) NOT NULL,
 BranchID INT NULL,
 InvID INT NULL,
 Status NVARCHAR(10) NOT NULL CONSTRAINT DF_CutClubSchoolDiscountUse_Status DEFAULT(N'APPLIED'),
 CreatedByUserID INT NULL,
 CreatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_CutClubSchoolDiscountUse_Created DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_CutClubSchoolDiscountUse PRIMARY KEY CLUSTERED(UseID),
 CONSTRAINT FK_CutClubSchoolDiscountUse_School FOREIGN KEY(SchoolID) REFERENCES dbo.CutClubSchool(SchoolID),
 CONSTRAINT CK_CutClubSchoolDiscountUse_Status CHECK(Status IN(N'APPLIED',N'VOIDED')),
 CONSTRAINT CK_CutClubSchoolDiscountUse_Amount CHECK(DiscountAmount>=0 AND DiscountAmount<=ListPrice AND PercentApplied BETWEEN 0 AND 100)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolDiscountUse') AND name=N'UX_CutClubSchoolDiscountUse_Day')
 CREATE UNIQUE INDEX UX_CutClubSchoolDiscountUse_Day ON dbo.CutClubSchoolDiscountUse(TenantId,ClientID,DayCairo) WHERE Status=N'APPLIED';
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolDiscountUse') AND name=N'IX_CutClubSchoolDiscountUse_School')
 CREATE INDEX IX_CutClubSchoolDiscountUse_School ON dbo.CutClubSchoolDiscountUse(TenantId,SchoolID,DayCairo) INCLUDE(DiscountAmount,Status);
GO
IF OBJECT_ID(N'dbo.CutClubSchoolSettings',N'U') IS NULL
CREATE TABLE dbo.CutClubSchoolSettings(
 TenantId UNIQUEIDENTIFIER NOT NULL,
 ConfigJson NVARCHAR(4000) NOT NULL,
 UpdatedByUserID INT NULL,
 UpdatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_CutClubSchoolSettings_Updated DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_CutClubSchoolSettings PRIMARY KEY CLUSTERED(TenantId),
 CONSTRAINT CK_CutClubSchoolSettings_Json CHECK(ISJSON(ConfigJson)=1)
);
GO
IF OBJECT_ID(N'dbo.CutClubSchoolGemAward',N'U') IS NULL
CREATE TABLE dbo.CutClubSchoolGemAward(
 AwardID BIGINT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 SchoolID INT NOT NULL,
 LevelReached TINYINT NOT NULL,
 ClientID INT NOT NULL,
 Gems TINYINT NOT NULL CONSTRAINT DF_CutClubSchoolGemAward_Gems DEFAULT(1),
 Status NVARCHAR(10) NOT NULL CONSTRAINT DF_CutClubSchoolGemAward_Status DEFAULT(N'ACTIVE'),
 CreatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_CutClubSchoolGemAward_Created DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_CutClubSchoolGemAward PRIMARY KEY CLUSTERED(AwardID),
 CONSTRAINT FK_CutClubSchoolGemAward_School FOREIGN KEY(SchoolID) REFERENCES dbo.CutClubSchool(SchoolID),
 CONSTRAINT CK_CutClubSchoolGemAward_Status CHECK(Status IN(N'ACTIVE',N'VOIDED')),
 CONSTRAINT CK_CutClubSchoolGemAward_Gems CHECK(Gems BETWEEN 1 AND 5)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolGemAward') AND name=N'UX_CutClubSchoolGemAward_Level')
 CREATE UNIQUE INDEX UX_CutClubSchoolGemAward_Level ON dbo.CutClubSchoolGemAward(TenantId,SchoolID,LevelReached,ClientID);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubSchoolGemAward') AND name=N'IX_CutClubSchoolGemAward_Client')
 CREATE INDEX IX_CutClubSchoolGemAward_Client ON dbo.CutClubSchoolGemAward(TenantId,ClientID,Status) INCLUDE(Gems,CreatedAtUtc,SchoolID,LevelReached);
GO
