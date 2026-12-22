SET XACT_ABORT ON;
IF DB_NAME() NOT IN (N'last132_agent', N'last132') THROW 51449, 'PURGE_PROBE_USER_UNEXPECTED_DB', 1;
BEGIN TRANSACTION;

-- The throwaway staff login the 2026-12-22 user-tools proof created on production. It is soft
-- deleted and cannot sign in; this removes the row and the membership it left behind.
--
-- Guarded by the login name and by the deleted flag: if 1027 is ever a different account (ids are
-- not promised), or the row is active again, nothing here runs. Idempotent: a second apply finds no
-- matching row and touches nothing.
DECLARE @userId INT = 1027;
DECLARE @tenantId UNIQUEIDENTIFIER = '413D433E-F36B-1410-8820-009EC495C7E1';

IF EXISTS (
  SELECT 1 FROM dbo.TblUser
  WHERE UserID = @userId
    AND loginName = N'instinct.probe.210533'
    AND ISNULL(isDeleted, 0) = 1
)
BEGIN
  DELETE FROM dbo.TblUserBranchAccess WHERE UserID = @userId;
  DELETE FROM dbo.LegacyIdMap
   WHERE TenantId = @tenantId AND EntityName = N'staff_user' AND LegacyKey = N'1027';
  DELETE FROM dbo.TenantMembership WHERE TenantId = @tenantId AND LegacyUserId = @userId;
  DELETE FROM dbo.TblUser WHERE UserID = @userId;
END

COMMIT TRANSACTION;
