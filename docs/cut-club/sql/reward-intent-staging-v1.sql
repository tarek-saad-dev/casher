/*
 Staging-only durable reward intent. Not in migration runner, no auto-apply.
 One unresolved/awaiting-ack intent per linked account/customer. Never remove
 an ambiguous intent solely because its consent window expired.
 Review and explicit operator approval required before any persistent DB DDL.
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME()<>N'last132_agent' OR SUSER_SNAME()<>N'drvo_agent'
  THROW 51966,'CUT CLUB reward intent schema: staging only',1;
IF OBJECT_ID(N'dbo.CutClubRewardCommand',N'U') IS NULL
  THROW 51967,'CUT CLUB reward command foundation missing',1;
BEGIN TRY
  BEGIN TRAN;
  IF OBJECT_ID(N'dbo.CutClubRewardIntent',N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.CutClubRewardIntent(
      TenantId UNIQUEIDENTIFIER NOT NULL,
      AccountId UNIQUEIDENTIFIER NOT NULL,
      CustomerId INT NOT NULL,
      BranchId INT NOT NULL,
      RequestKey VARCHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
      ItemId INT NOT NULL,
      ExpectedCoins DECIMAL(18,2) NOT NULL,
      CreatedAtUtc DATETIME2 NOT NULL,
      ConsentExpiresAtUtc DATETIME2 NOT NULL,
      CONSTRAINT PK_CutClubRewardIntent PRIMARY KEY(TenantId,AccountId),
      CONSTRAINT UQ_CutClubRewardIntent_Customer UNIQUE(TenantId,CustomerId),
      CONSTRAINT UQ_CutClubRewardIntent_Key UNIQUE(RequestKey),
      CONSTRAINT FK_CutClubRewardIntent_Tenant FOREIGN KEY(TenantId) REFERENCES dbo.Tenant(TenantId),
      CONSTRAINT FK_CutClubRewardIntent_Account FOREIGN KEY(AccountId) REFERENCES dbo.CutClubMemberAccount(AccountID),
      CONSTRAINT FK_CutClubRewardIntent_Customer FOREIGN KEY(CustomerId) REFERENCES dbo.TblClient(ClientID),
      CONSTRAINT CK_CutClubRewardIntent_Consent CHECK(CustomerId>0 AND BranchId>0 AND ItemId IN(15,16,17,18)
        AND ExpectedCoins>0 AND ConsentExpiresAtUtc>CreatedAtUtc)
    );
  END;
  COMMIT TRAN;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT>0 ROLLBACK TRAN;
  THROW;
END CATCH;
