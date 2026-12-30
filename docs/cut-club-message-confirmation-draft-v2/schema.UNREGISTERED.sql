-- DESIGN ONLY; NOT A REGISTERED MIGRATION. Do not apply to production.
-- Migration ID UNASSIGNED. Requires reviewed live schema metadata and isolated
-- SQL acceptance, old-version writer compatibility, and separate authorization.
-- No default/backfill: historic sessions may have been issued in OTP pause mode.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.CutClubCustomerSession',N'U') IS NULL
 OR OBJECT_ID(N'dbo.CutClubOtpPending',N'U') IS NULL
 OR OBJECT_ID(N'dbo.CutClubMemberAccount',N'U') IS NULL
 THROW 51521,'CUT CLUB wallet prerequisites missing',1;
IF COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthMethod') IS NOT NULL
 OR COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthProofMethod') IS NOT NULL
 OR COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthVerifiedAtUtc') IS NOT NULL
 OR COL_LENGTH(N'dbo.CutClubCustomerSession',N'OtpVerifiedAtUtc') IS NOT NULL
 OR COL_LENGTH(N'dbo.CutClubCustomerSession',N'AuthProofChallengeID') IS NOT NULL
 OR OBJECT_ID(N'dbo.CutClubMessagePending',N'U') IS NOT NULL
 THROW 51522,'Unexpected proof schema exists; inspect rather than mutate',1;

ALTER TABLE dbo.CutClubCustomerSession ADD
 AuthProofMethod VARCHAR(24) NULL,
 AuthVerifiedAtUtc DATETIME2(3) NULL,
 OtpVerifiedAtUtc DATETIME2(3) NULL,
 AuthProofChallengeID UNIQUEIDENTIFIER NULL;
-- Existing rows retain all NULL (unknown); older writers also remain unknown.
-- Only successful OTP consumption may issue explicit OTP provenance.
-- Message confirmation never populates OtpVerifiedAtUtc; re-auth issues a new OTP session.
EXEC(N'ALTER TABLE dbo.CutClubCustomerSession WITH CHECK ADD CONSTRAINT CK_CutClubSession_AuthProof
 CHECK (
 (AuthProofMethod IS NULL AND AuthVerifiedAtUtc IS NULL AND OtpVerifiedAtUtc IS NULL AND AuthProofChallengeID IS NULL)
 OR (AuthProofMethod IS NOT NULL AND AuthProofMethod=''OTP'' AND AuthVerifiedAtUtc IS NOT NULL AND AuthProofChallengeID IS NOT NULL
 AND OtpVerifiedAtUtc IS NOT NULL AND OtpVerifiedAtUtc=AuthVerifiedAtUtc AND AuthVerifiedAtUtc<=CreatedAtUtc)
 OR (AuthProofMethod IS NOT NULL AND AuthProofMethod=''WHATSAPP_MESSAGE'' AND AuthVerifiedAtUtc IS NOT NULL AND AuthProofChallengeID IS NOT NULL
 AND OtpVerifiedAtUtc IS NULL AND AuthVerifiedAtUtc<=CreatedAtUtc)
 )');
EXEC(N'CREATE UNIQUE INDEX UX_CutClubSession_AuthProofChallenge ON dbo.CutClubCustomerSession(TenantId,AuthProofMethod,AuthProofChallengeID) WHERE AuthProofChallengeID IS NOT NULL');

CREATE TABLE dbo.CutClubMessagePending (
 TokenDigest CHAR(64) NOT NULL CONSTRAINT PK_CutClubMessagePending PRIMARY KEY,
 TenantId UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.Tenant(TenantId),
 PhoneNormalized NVARCHAR(20) NOT NULL,
 Purpose VARCHAR(24) NOT NULL,
 RequestID UNIQUEIDENTIFIER NOT NULL,
 ChallengeID UNIQUEIDENTIFIER NOT NULL,
 ProviderBusinessID UNIQUEIDENTIFIER NOT NULL,
 ProviderIntegrationID UNIQUEIDENTIFIER NOT NULL,
 ProviderChannelID UNIQUEIDENTIFIER NOT NULL,
 ProviderAccountKey NVARCHAR(256) NOT NULL,
 DestinationPhone NVARCHAR(20) NOT NULL,
 Status VARCHAR(16) NOT NULL,
 VerifyLease UNIQUEIDENTIFIER NULL,
 CreatedAtUtc DATETIME2(3) NOT NULL,
 ExpiresAtUtc DATETIME2(3) NOT NULL,
 InboundAtUtc DATETIME2(3) NULL,
 ProviderConsumedAtUtc DATETIME2(3) NULL,
 ConsumedAtUtc DATETIME2(3) NULL,
 CONSTRAINT UQ_CutClubMessagePending_Request UNIQUE(TenantId,RequestID),
 CONSTRAINT UQ_CutClubMessagePending_ProviderChallenge UNIQUE(ProviderBusinessID,ProviderIntegrationID,ProviderChannelID,ChallengeID),
 CONSTRAINT CK_CutClubMessagePending_Purpose CHECK(Purpose IN ('LOGIN','CUT_CLUB_SIGNUP')),
 CONSTRAINT CK_CutClubMessagePending_Expiry CHECK(ExpiresAtUtc>CreatedAtUtc AND DATEDIFF_BIG(MILLISECOND,CreatedAtUtc,ExpiresAtUtc)<=120000),
 CONSTRAINT CK_CutClubMessagePending_ExactStatus CHECK(
  (Status='READY' AND VerifyLease IS NULL AND InboundAtUtc IS NULL AND ProviderConsumedAtUtc IS NULL AND ConsumedAtUtc IS NULL)
  OR (Status='VERIFYING' AND VerifyLease IS NOT NULL AND InboundAtUtc IS NULL AND ProviderConsumedAtUtc IS NULL AND ConsumedAtUtc IS NULL)
  OR (Status='CANCELLED' AND VerifyLease IS NULL AND InboundAtUtc IS NULL AND ProviderConsumedAtUtc IS NULL AND ConsumedAtUtc IS NULL)
  OR (Status='CONSUMED' AND VerifyLease IS NULL AND InboundAtUtc IS NOT NULL AND ProviderConsumedAtUtc IS NOT NULL AND ConsumedAtUtc IS NOT NULL
      AND InboundAtUtc>=CreatedAtUtc AND ProviderConsumedAtUtc>=InboundAtUtc AND ConsumedAtUtc>=ProviderConsumedAtUtc AND ConsumedAtUtc<ExpiresAtUtc))
);
COMMIT TRANSACTION;
