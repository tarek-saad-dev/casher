-- DESIGN PROPOSAL ONLY: not registered in DRVO_MIGRATIONS.
-- No historical contact backfill; no account is automatically recovery-enabled.
-- The binding retains the exact original membership/account; no cascade.
CREATE TABLE dbo.TenantRecoveryOwner (
  TenantId uniqueidentifier NOT NULL,
  MembershipId uniqueidentifier NOT NULL,
  LegacyUserId int NOT NULL,
  RecordedAtUtc datetime2(3) NOT NULL CONSTRAINT DF_TenantRecoveryOwner_Recorded DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_TenantRecoveryOwner PRIMARY KEY (TenantId),
  CONSTRAINT UQ_TenantRecoveryOwner_Membership UNIQUE (MembershipId),
  CONSTRAINT UQ_TenantRecoveryOwner_Account UNIQUE (LegacyUserId),
  CONSTRAINT FK_TenantRecoveryOwner_Membership FOREIGN KEY (MembershipId) REFERENCES dbo.TenantMembership(MembershipId),
  CONSTRAINT CK_TenantRecoveryOwner_Account CHECK (LegacyUserId > 0)
);
