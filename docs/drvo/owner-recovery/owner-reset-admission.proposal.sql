-- Disposable QA only. Fixed-length HMAC identifiers; no raw login, phone or IP.
CREATE TABLE dbo.OwnerResetAdmission (
  BucketKey char(64) NOT NULL PRIMARY KEY,
  WindowExpiresAtUtc datetime2(3) NOT NULL,
  AttemptCount int NOT NULL CHECK(AttemptCount BETWEEN 1 AND 120)
);
CREATE INDEX IX_OwnerResetAdmission_Expiry ON dbo.OwnerResetAdmission(WindowExpiresAtUtc);
