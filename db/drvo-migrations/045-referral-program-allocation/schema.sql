-- Allocation evidence, not a wallet or payable balance. No backfill.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.ReferralProgramAllocation',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.ReferralProgramAllocation(
  TenantId UNIQUEIDENTIFIER NOT NULL,
  ClaimID BIGINT NOT NULL,
  ReferrerClientID INT NOT NULL,
  ProgramId UNIQUEIDENTIFIER NOT NULL,
  ProgramVersion INT NOT NULL,
  LifecycleRevision INT NOT NULL,
  InvoiceID INT NOT NULL,
  OccurredAtUtc DATETIME2(0) NOT NULL,
  MonthKey CHAR(7) NOT NULL,
  RewardUnit NVARCHAR(16) NOT NULL,
  AwardUnits BIGINT NOT NULL,
  CONSTRAINT PK_ReferralProgramAllocation PRIMARY KEY(TenantId,ClaimID),
  CONSTRAINT UQ_ReferralAllocation_Invoice UNIQUE(TenantId,InvoiceID),
  CONSTRAINT FK_ReferralAllocation_Claim FOREIGN KEY(TenantId,ClaimID,ReferrerClientID)
   REFERENCES dbo.TblReferralVisitClaim(TenantId,ClaimID,ReferrerClientID),
  CONSTRAINT FK_ReferralAllocation_Draft FOREIGN KEY(TenantId,ProgramId,ProgramVersion)
   REFERENCES dbo.ReferralProgramDraftVersion(TenantId,ProgramId,Version),
  CONSTRAINT FK_ReferralAllocation_Lifecycle FOREIGN KEY(TenantId,ProgramId,LifecycleRevision)
   REFERENCES dbo.ReferralProgramLifecycleEvent(TenantId,ProgramId,Revision),
  CONSTRAINT CK_ReferralAllocation_Amount CHECK(InvoiceID>0 AND AwardUnits BETWEEN 0 AND 1000000000
   AND RewardUnit IN(N'CREDIT_MINOR',N'COINS',N'VOUCHER_BPS')
   AND (RewardUnit<>N'VOUCHER_BPS' OR AwardUnits BETWEEN 1 AND 9999))
 );
END;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.ReferralProgramAllocation') AND name=N'IX_ReferralAllocation_Program')
 CREATE INDEX IX_ReferralAllocation_Program ON dbo.ReferralProgramAllocation(TenantId,ProgramId,ReferrerClientID,MonthKey,ProgramVersion)
 INCLUDE(RewardUnit,AwardUnits);
GO
