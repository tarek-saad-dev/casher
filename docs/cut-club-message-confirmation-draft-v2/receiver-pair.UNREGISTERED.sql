-- DESIGN ONLY / UNREGISTERED / NO PRODUCTION EXECUTION.
-- New migration number UNASSIGNED. Create no mapping from a guessed phone,
-- masked UI, browser input or global integration config. Each verified row
-- requires independently approved signed provider receiver proof and exact pin.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.Tenant',N'U') IS NULL OR OBJECT_ID(N'dbo.CutClubMessageReceiverPair',N'U') IS NOT NULL
 THROW 51523,'Missing tenant prerequisite or existing receiver mapping; inspect first',1;
CREATE TABLE dbo.CutClubMessageReceiverPair(
 TenantId UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_CutClubMessageReceiverPair PRIMARY KEY REFERENCES dbo.Tenant(TenantId),
 ProviderBusinessID UNIQUEIDENTIFIER NOT NULL,
 ProviderIntegrationID UNIQUEIDENTIFIER NOT NULL,
 ProviderChannelID UNIQUEIDENTIFIER NOT NULL,
 ProviderAccountKey NVARCHAR(256) COLLATE Latin1_General_100_BIN2 NOT NULL,
 DestinationPhone NVARCHAR(20) NOT NULL,
 ProviderOrigin NVARCHAR(512) COLLATE Latin1_General_100_BIN2 NOT NULL,
 MappingEvidenceID UNIQUEIDENTIFIER NOT NULL,
 VerifiedAtUtc DATETIME2(3) NOT NULL,
 RevokedAtUtc DATETIME2(3) NULL,
 State VARCHAR(16) NOT NULL,
 CONSTRAINT UQ_CutClubReceiver_Integration UNIQUE(ProviderIntegrationID,ProviderChannelID),
 CONSTRAINT UQ_CutClubReceiver_Evidence UNIQUE(MappingEvidenceID),
 CONSTRAINT CK_CutClubReceiver_State CHECK(
  (State='VERIFIED' AND RevokedAtUtc IS NULL) OR
  (State='REVOKED' AND RevokedAtUtc IS NOT NULL AND RevokedAtUtc>=VerifiedAtUtc)),
 CONSTRAINT CK_CutClubReceiver_Phone CHECK(DestinationPhone NOT LIKE N'%[^0-9]%' AND LEN(DestinationPhone) BETWEEN 8 AND 15 AND LEFT(DestinationPhone,1)<>N'0'),
 CONSTRAINT CK_CutClubReceiver_Origin CHECK(ProviderOrigin LIKE N'https://%' AND LEN(ProviderOrigin)>8)
);
COMMIT TRANSACTION;
