-- DESIGN PROPOSAL ONLY. Not part of DRVO_MIGRATIONS. Do not run manually.
-- Register the reviewed immutable migration only after migration identities
-- in pending CUT CLUB / referral tracks are reconciled.
-- Sparse account-scoped storage; missing row is epoch zero on a successful read.
-- Preserve epoch rows, including inactive accounts; no cascade or reset to zero.
CREATE TABLE dbo.StaffCredentialEpoch (
  UserID int NOT NULL,
  CredentialEpoch int NOT NULL,
  ChangedAtUtc datetime2(3) NOT NULL CONSTRAINT DF_StaffCredentialEpoch_ChangedAtUtc DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_StaffCredentialEpoch PRIMARY KEY (UserID),
  CONSTRAINT CK_StaffCredentialEpoch_Positive CHECK (UserID > 0 AND CredentialEpoch > 0)
);
