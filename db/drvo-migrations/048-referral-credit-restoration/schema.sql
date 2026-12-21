-- Full promotional-credit purchase refund evidence. No cash payout.
-- One restoration per original spend; amount is inherited, never entered twice.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.ReferralProgramCreditRestoration',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.ReferralProgramCreditRestoration(
  TenantId UNIQUEIDENTIFIER NOT NULL,
  InvoiceID INT NOT NULL,
  ActorUserID INT NOT NULL,
  CreatedAtUtc DATETIME2(3) NOT NULL CONSTRAINT DF_ReferralCreditRestoration_Created DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_ReferralProgramCreditRestoration PRIMARY KEY(TenantId,InvoiceID),
  CONSTRAINT FK_ReferralCreditRestoration_Spend FOREIGN KEY(TenantId,InvoiceID)
    REFERENCES dbo.ReferralProgramCreditSpend(TenantId,InvoiceID),
  CONSTRAINT CK_ReferralCreditRestoration_Actor CHECK(ActorUserID>0)
 );
END;
GO
