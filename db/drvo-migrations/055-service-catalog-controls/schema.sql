-- Additive only. Zero means no custom service order. No explicit backfill.
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 10000;
BEGIN TRY
  BEGIN TRANSACTION;
  IF OBJECT_ID(N'dbo.TblCat', N'U') IS NULL OR OBJECT_ID(N'dbo.TblPro', N'U') IS NULL
    THROW 51001, 'Service catalog tables are missing', 1;
  IF COL_LENGTH(N'dbo.TblCat', N'IsActive') IS NULL
    ALTER TABLE dbo.TblCat ADD IsActive BIT NOT NULL CONSTRAINT DF_TblCat_IsActive DEFAULT (1);
  IF COL_LENGTH(N'dbo.TblPro', N'SortOrder') IS NULL
    ALTER TABLE dbo.TblPro ADD SortOrder INT NOT NULL CONSTRAINT DF_TblPro_SortOrder DEFAULT (0);
  IF NOT EXISTS (
    SELECT 1 FROM sys.columns c JOIN sys.default_constraints d ON d.object_id=c.default_object_id
    WHERE c.object_id=OBJECT_ID(N'dbo.TblCat') AND c.name=N'IsActive'
      AND c.system_type_id=TYPE_ID(N'bit') AND c.is_nullable=0
      AND REPLACE(REPLACE(REPLACE(d.definition,N'(',N''),N')',N''),N' ',N'')=N'1'
  ) OR NOT EXISTS (
    SELECT 1 FROM sys.columns c JOIN sys.default_constraints d ON d.object_id=c.default_object_id
    WHERE c.object_id=OBJECT_ID(N'dbo.TblPro') AND c.name=N'SortOrder'
      AND c.system_type_id=TYPE_ID(N'int') AND c.is_nullable=0
      AND REPLACE(REPLACE(REPLACE(d.definition,N'(',N''),N')',N''),N' ',N'')=N'0'
  )
    THROW 51002, 'Service catalog column or default is incompatible', 1;
  COMMIT TRANSACTION;
END TRY
BEGIN CATCH
  IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
  SET LOCK_TIMEOUT -1;
  THROW;
END CATCH;
SET LOCK_TIMEOUT -1;
