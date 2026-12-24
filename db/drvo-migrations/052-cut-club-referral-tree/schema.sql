-- CUT CLUB referral tree: settings and the record of every tree reward.
-- Additive only; re-runnable. Nothing reads these tables until
-- CUT_CLUB_REFERRAL_TREE_ADMIN_ENABLED / CUT_CLUB_REFERRAL_TREE_ENABLED are switched on.
-- The tree itself is TblReferralVisitClaim (each customer has at most one referrer).
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.CutClubReferralTreeSettings',N'U') IS NULL
CREATE TABLE dbo.CutClubReferralTreeSettings(
 TenantId UNIQUEIDENTIFIER NOT NULL,
 Revision INT NOT NULL,
 SettingsJson NVARCHAR(4000) NOT NULL,
 UpdatedByUserID INT NULL,
 UpdatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_RefTreeSettings_Updated DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_RefTreeSettings PRIMARY KEY CLUSTERED(TenantId),
 CONSTRAINT CK_RefTreeSettings_Revision CHECK(Revision>=1),
 CONSTRAINT CK_RefTreeSettings_Json CHECK(ISJSON(SettingsJson)=1)
);
GO
IF OBJECT_ID(N'dbo.CutClubReferralTreeAward',N'U') IS NULL
CREATE TABLE dbo.CutClubReferralTreeAward(
 AwardID BIGINT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 AwardKey NVARCHAR(64) NOT NULL,
 Kind NVARCHAR(24) NOT NULL,
 BeneficiaryClientID INT NOT NULL,
 SourceClientID INT NULL,
 SourceClaimID BIGINT NULL,
 SourceInvID INT NULL,
 MilestoneSize INT NULL,
 Coins INT NOT NULL CONSTRAINT DF_RefTreeAward_Coins DEFAULT(0),
 Gems INT NOT NULL CONSTRAINT DF_RefTreeAward_Gems DEFAULT(0),
 TitleAr NVARCHAR(40) NULL,
 Status NVARCHAR(16) NOT NULL,
 HoldReason NVARCHAR(24) NULL,
 CoinLedgerID INT NULL,
 SettingsRevision INT NOT NULL,
 CreatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_RefTreeAward_Created DEFAULT SYSUTCDATETIME(),
 ReversedAtUtc DATETIME2(0) NULL,
 ReversalLedgerID INT NULL,
 ReversalReason NVARCHAR(32) NULL,
 CONSTRAINT PK_RefTreeAward PRIMARY KEY CLUSTERED(AwardID),
 CONSTRAINT UQ_RefTreeAward_Key UNIQUE(TenantId,AwardKey),
 CONSTRAINT CK_RefTreeAward_Kind CHECK(Kind IN(N'LEVEL2',N'SECOND_VISIT_FRIEND',N'SECOND_VISIT_REFERRER',N'MILESTONE')),
 CONSTRAINT CK_RefTreeAward_Status CHECK(Status IN(N'ACTIVE',N'WITHHELD',N'REVERSED')),
 CONSTRAINT CK_RefTreeAward_Amounts CHECK(Coins>=0 AND Coins<=100000 AND Gems>=0 AND Gems<=100),
 CONSTRAINT CK_RefTreeAward_Milestone CHECK((Kind=N'MILESTONE' AND MilestoneSize>=1) OR (Kind<>N'MILESTONE' AND MilestoneSize IS NULL)),
 CONSTRAINT CK_RefTreeAward_Hold CHECK((Status=N'WITHHELD' AND HoldReason IS NOT NULL) OR Status<>N'WITHHELD'),
 CONSTRAINT CK_RefTreeAward_Reversed CHECK((Status=N'REVERSED' AND ReversedAtUtc IS NOT NULL) OR (Status<>N'REVERSED' AND ReversedAtUtc IS NULL))
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubReferralTreeAward') AND name=N'IX_RefTreeAward_Beneficiary')
 CREATE INDEX IX_RefTreeAward_Beneficiary ON dbo.CutClubReferralTreeAward(TenantId,BeneficiaryClientID,Status)
  INCLUDE(Kind,Coins,Gems,TitleAr,MilestoneSize,CreatedAtUtc);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubReferralTreeAward') AND name=N'IX_RefTreeAward_SourceInv')
 CREATE INDEX IX_RefTreeAward_SourceInv ON dbo.CutClubReferralTreeAward(SourceInvID) INCLUDE(TenantId,Status)
  WHERE SourceInvID IS NOT NULL;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.CutClubReferralTreeAward') AND name=N'IX_RefTreeAward_SourceClaim')
 CREATE INDEX IX_RefTreeAward_SourceClaim ON dbo.CutClubReferralTreeAward(TenantId,SourceClaimID) INCLUDE(Status)
  WHERE SourceClaimID IS NOT NULL;
GO
