/** Minimal synthetic Location contract shared by disposable SQL proofs.
 * Mirrors migration 001 ownership/status constraints; no business SQL.
 * Callers independently verify disposable database identity before executing.
 */
export const DISPOSABLE_GROWTH_LOCATION_SQL = `
CREATE TABLE dbo.Location (
  TenantId UNIQUEIDENTIFIER NOT NULL,
  LegacyBranchId INT NOT NULL,
  Status NVARCHAR(20) NOT NULL DEFAULT N'active',
  UNIQUE (TenantId, LegacyBranchId),
  CHECK (Status IN (N'active', N'suspended'))
);
`;
