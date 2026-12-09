-- Unregistered proposal: disposable SQL only; no production application.
-- One bounded challenge row per recorded owner. No OTP or password stored here.
CREATE TABLE dbo.OwnerPasswordReset (
  TenantId uniqueidentifier NOT NULL PRIMARY KEY,
  ResetId uniqueidentifier NOT NULL UNIQUE,
  ProviderChallengeId uniqueidentifier NOT NULL UNIQUE,
  MembershipId uniqueidentifier NOT NULL,
  LegacyUserId int NOT NULL,
  PhoneNormalized varchar(12) NOT NULL,
  CredentialEpoch int NOT NULL,
  ContactVerifiedAtUtc datetime2(3) NOT NULL,
  ExpiresAtUtc datetime2(3) NOT NULL,
  CreatedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  ConsumedAtUtc datetime2(3) NULL,
  CONSTRAINT FK_OwnerPasswordReset_Owner FOREIGN KEY(TenantId) REFERENCES dbo.TenantRecoveryOwner(TenantId),
  CONSTRAINT CK_OwnerPasswordReset_Epoch CHECK(CredentialEpoch>=0),
  CONSTRAINT CK_OwnerPasswordReset_User CHECK(LegacyUserId>0),
  CONSTRAINT CK_OwnerPasswordReset_Phone CHECK(LEN(PhoneNormalized)=12 AND PhoneNormalized LIKE '201[0125]%' AND PhoneNormalized NOT LIKE '%[^0-9]%')
);
