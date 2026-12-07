/*
 * Unregistered candidate: public display data only. Do not execute against
 * a business database or allocate an ID until canonical registry reconciliation.
 * No backfill, no changes to existing booking, HR, catalog or finance tables.
 */
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRY
  BEGIN TRAN;
  IF OBJECT_ID(N'dbo.BranchPublicProfile', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.BranchPublicProfile (
      TenantId UNIQUEIDENTIFIER NOT NULL,
      BranchId INT NOT NULL,
      ProfileJson NVARCHAR(4096) NOT NULL,
      Published BIT NOT NULL CONSTRAINT DF_BranchPublicProfile_Published DEFAULT 0,
      Revision INT NOT NULL CONSTRAINT DF_BranchPublicProfile_Revision DEFAULT 1,
      UpdatedAtUtc DATETIME2(3) NOT NULL CONSTRAINT DF_BranchPublicProfile_Updated DEFAULT SYSUTCDATETIME(),
      UpdatedByUserId INT NOT NULL,
      CONSTRAINT PK_BranchPublicProfile PRIMARY KEY (TenantId, BranchId),
      CONSTRAINT FK_BranchPublicProfile_Location FOREIGN KEY (TenantId, BranchId)
        REFERENCES dbo.Location (TenantId, LegacyBranchId),
      CONSTRAINT CK_BranchPublicProfile_Json CHECK (ISJSON(ProfileJson) = 1 AND LEFT(ProfileJson,1) = N'{'),
      CONSTRAINT CK_BranchPublicProfile_Revision CHECK (Revision > 0),
      CONSTRAINT CK_BranchPublicProfile_Actor CHECK (UpdatedByUserId > 0)
    );
  END;
  IF OBJECT_ID(N'dbo.BarberPublicProfile', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.BarberPublicProfile (
      TenantId UNIQUEIDENTIFIER NOT NULL,
      BranchId INT NOT NULL,
      EmpId INT NOT NULL,
      ProfileJson NVARCHAR(4096) NOT NULL,
      Published BIT NOT NULL CONSTRAINT DF_BarberPublicProfile_Published DEFAULT 0,
      Revision INT NOT NULL CONSTRAINT DF_BarberPublicProfile_Revision DEFAULT 1,
      UpdatedAtUtc DATETIME2(3) NOT NULL CONSTRAINT DF_BarberPublicProfile_Updated DEFAULT SYSUTCDATETIME(),
      UpdatedByUserId INT NOT NULL,
      CONSTRAINT PK_BarberPublicProfile PRIMARY KEY (TenantId, BranchId, EmpId),
      CONSTRAINT FK_BarberPublicProfile_Location FOREIGN KEY (TenantId, BranchId)
        REFERENCES dbo.Location (TenantId, LegacyBranchId),
      CONSTRAINT FK_BarberPublicProfile_Employee FOREIGN KEY (TenantId, EmpId)
        REFERENCES dbo.TblEmp (TenantId, EmpID),
      CONSTRAINT CK_BarberPublicProfile_Json CHECK (ISJSON(ProfileJson) = 1 AND LEFT(ProfileJson,1) = N'{'),
      CONSTRAINT CK_BarberPublicProfile_Revision CHECK (Revision > 0),
      CONSTRAINT CK_BarberPublicProfile_Actor CHECK (UpdatedByUserId > 0)
    );
  END;
  IF OBJECT_ID(N'dbo.PublicProfileRevisionAudit', N'U') IS NULL
  BEGIN
    CREATE TABLE dbo.PublicProfileRevisionAudit (
      AuditId BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_PublicProfileRevisionAudit PRIMARY KEY,
      TenantId UNIQUEIDENTIFIER NOT NULL,
      BranchId INT NOT NULL,
      EmpId INT NULL,
      Revision INT NOT NULL,
      ActorUserId INT NOT NULL,
      Action NVARCHAR(12) NOT NULL,
      OccurredAtUtc DATETIME2(3) NOT NULL CONSTRAINT DF_PublicProfileRevisionAudit_At DEFAULT SYSUTCDATETIME(),
      CONSTRAINT CK_PublicProfileRevisionAudit_Action CHECK (Action IN (N'draft',N'publish',N'unpublish')),
      CONSTRAINT CK_PublicProfileRevisionAudit_Ids CHECK (BranchId > 0 AND (EmpId IS NULL OR EmpId > 0) AND Revision > 0 AND ActorUserId > 0)
    );
    CREATE UNIQUE INDEX UX_PublicProfileRevisionAudit_Revision
      ON dbo.PublicProfileRevisionAudit(TenantId, BranchId, EmpId, Revision);
  END;
  COMMIT TRAN;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRAN;
  THROW;
END CATCH;
