-- Unregistered design proposal, disposable SQL only. No legacy contact backfill.
-- One pending or verified first phone per recorded owner. No replacement of a verified
-- phone, no recovery authorization, and no OTP code storage in this initial slice.
CREATE TABLE dbo.OwnerRecoveryContact (
  TenantId uniqueidentifier NOT NULL,
  PhoneNormalized varchar(12) NOT NULL,
  ChallengeId uniqueidentifier NOT NULL,
  CredentialEpoch int NOT NULL,
  ExpiresAtUtc datetime2(3) NOT NULL,
  ReauthenticatedAtUtc datetime2(3) NOT NULL,
  -- Hash of exact signed session token; NULL only for internal fixture path.
  SessionBinding char(64) NULL,
  CreatedAtUtc datetime2(3) NOT NULL CONSTRAINT DF_OwnerRecoveryContact_Created DEFAULT SYSUTCDATETIME(),
  VerifiedAtUtc datetime2(3) NULL,
  CONSTRAINT PK_OwnerRecoveryContact PRIMARY KEY(TenantId),
  CONSTRAINT FK_OwnerRecoveryContact_Owner FOREIGN KEY(TenantId) REFERENCES dbo.TenantRecoveryOwner(TenantId),
  CONSTRAINT UQ_OwnerRecoveryContact_Challenge UNIQUE(ChallengeId),
  CONSTRAINT CK_OwnerRecoveryContact_Epoch CHECK(CredentialEpoch >= 0),
  CONSTRAINT CK_OwnerRecoveryContact_Phone CHECK(LEN(PhoneNormalized)=12 AND PhoneNormalized LIKE '201[0125]%' AND PhoneNormalized NOT LIKE '%[^0-9]%')
);
CREATE UNIQUE INDEX UX_OwnerRecoveryContact_VerifiedPhone
  ON dbo.OwnerRecoveryContact(PhoneNormalized) WHERE VerifiedAtUtc IS NOT NULL;
