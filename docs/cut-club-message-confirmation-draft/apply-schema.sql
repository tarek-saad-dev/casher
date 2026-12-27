-- DRAFT additive schema; deliberately outside automatic migration registry.
-- Review latest migration IDs and official PLAN/APPLY before activation.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.CutClubCustomerSession',N'U') IS NULL OR OBJECT_ID(N'dbo.CutClubOtpPending',N'U') IS NULL
  THROW 51521,'CUT CLUB member wallet schema prerequisite missing',1;
IF COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthMethod') IS NULL
  ALTER TABLE dbo.CutClubCustomerSession ADD AuthMethod VARCHAR(24) NOT NULL CONSTRAINT DF_CutClubCustomerSession_AuthMethod DEFAULT('OTP');
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE name=N'CK_CutClubCustomerSession_AuthMethod' AND parent_object_id=OBJECT_ID(N'dbo.CutClubCustomerSession'))
  EXEC(N'ALTER TABLE dbo.CutClubCustomerSession ADD CONSTRAINT CK_CutClubCustomerSession_AuthMethod CHECK(AuthMethod IN (''OTP'',''WHATSAPP_MESSAGE''))');
IF OBJECT_ID(N'dbo.CutClubMessagePending',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.CutClubMessagePending(
    TokenDigest CHAR(64) NOT NULL CONSTRAINT PK_CutClubMessagePending PRIMARY KEY,
    TenantId UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.Tenant(TenantId),
    PhoneNormalized NVARCHAR(20) NOT NULL,
    Purpose VARCHAR(24) NOT NULL,
    RequestID UNIQUEIDENTIFIER NOT NULL,
    ChallengeID UNIQUEIDENTIFIER NOT NULL,
    Status VARCHAR(16) NOT NULL,
    VerifyLease UNIQUEIDENTIFIER NULL,
    ExpiresAtUtc DATETIME2 NOT NULL,
    CreatedAtUtc DATETIME2 NOT NULL CONSTRAINT DF_CutClubMessagePending_Created DEFAULT SYSUTCDATETIME(),
    ConsumedAtUtc DATETIME2 NULL,
    CONSTRAINT UQ_CutClubMessagePending_Request UNIQUE(TenantId,RequestID),
    CONSTRAINT UQ_CutClubMessagePending_Challenge UNIQUE(TenantId,ChallengeID),
    CONSTRAINT CK_CutClubMessagePending_Purpose CHECK(Purpose IN ('LOGIN','CUT_CLUB_SIGNUP')),
    CONSTRAINT CK_CutClubMessagePending_Status CHECK((Status='READY' AND VerifyLease IS NULL AND ConsumedAtUtc IS NULL)
      OR (Status='VERIFYING' AND VerifyLease IS NOT NULL AND ConsumedAtUtc IS NULL)
      OR (Status='CONSUMED' AND VerifyLease IS NULL AND ConsumedAtUtc IS NOT NULL)
      OR (Status='CANCELLED' AND VerifyLease IS NULL AND ConsumedAtUtc IS NULL))
  );
END;
COMMIT TRANSACTION;
