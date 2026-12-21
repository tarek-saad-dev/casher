-- Promotional discount credit only; earned units come from immutable allocations.
-- No stored balance, cash withdrawal, historical backfill or production consumer.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.ReferralProgramCreditSpend',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.ReferralProgramCreditSpend(
  TenantId UNIQUEIDENTIFIER NOT NULL,
  InvoiceID INT NOT NULL,
  ClientID INT NOT NULL,
  AmountMinor BIGINT NOT NULL,
  CreatedAtUtc DATETIME2(3) NOT NULL CONSTRAINT DF_ReferralCreditSpend_Created DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_ReferralProgramCreditSpend PRIMARY KEY(TenantId,InvoiceID),
  CONSTRAINT FK_ReferralCreditSpend_Client FOREIGN KEY(TenantId,ClientID) REFERENCES dbo.TblClient(TenantId,ClientID),
  CONSTRAINT CK_ReferralCreditSpend_Amount CHECK(InvoiceID>0 AND AmountMinor BETWEEN 1 AND 1000000000)
 );
END;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.ReferralProgramCreditSpend') AND name=N'IX_ReferralCreditSpend_Client')
 CREATE INDEX IX_ReferralCreditSpend_Client ON dbo.ReferralProgramCreditSpend(TenantId,ClientID) INCLUDE(AmountMinor);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.ReferralProgramAllocation') AND name=N'IX_ReferralAllocation_CreditOwner')
 CREATE INDEX IX_ReferralAllocation_CreditOwner ON dbo.ReferralProgramAllocation(TenantId,ReferrerClientID)
 INCLUDE(AwardUnits) WHERE RewardUnit=N'CREDIT_MINOR';
GO
