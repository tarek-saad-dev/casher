-- Branch hours for one date (closed day, late open, early close). Reviewed compatibility repair; do not run in production without a recovery plan.
-- One active row per branch and date; cancelled rows are kept for the record.
-- Filtered indexes require deterministic SET settings, including in sqlcmd and migration runners.
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
SET XACT_ABORT ON;
BEGIN TRY
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.TblBranchExceptionalHours', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblBranchExceptionalHours (
    ExceptionID BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblBranchExceptionalHours PRIMARY KEY,
    BranchID INT NOT NULL,
    BusinessDate DATE NOT NULL,
    IsClosed BIT NOT NULL CONSTRAINT DF_TblBranchExHours_Closed DEFAULT (0),
    OpenTime TIME NULL,
    CloseTime TIME NULL,
    EndDayOffset TINYINT NOT NULL CONSTRAINT DF_TblBranchExHours_Offset DEFAULT (0),
    ReasonText NVARCHAR(300) NULL,
    IsActive BIT NOT NULL CONSTRAINT DF_TblBranchExHours_Active DEFAULT (1),
    CreatedByUserID INT NULL,
    CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_TblBranchExHours_Created DEFAULT (SYSUTCDATETIME()),
    CancelledAt DATETIME2 NULL,
    CancelledByUserID INT NULL,
    CONSTRAINT FK_TblBranchExHours_Branch FOREIGN KEY (BranchID) REFERENCES dbo.TblBranch(BranchID),
    CONSTRAINT CK_TblBranchExHours_Shape CHECK (
      EndDayOffset IN (0, 1)
      AND (IsClosed = 1 OR (OpenTime IS NOT NULL AND CloseTime IS NOT NULL))
    )
  );
END;

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE object_id = OBJECT_ID(N'dbo.TblBranchExceptionalHours') AND name = N'UX_TblBranchExHours_ActiveDay'
)
  CREATE UNIQUE INDEX UX_TblBranchExHours_ActiveDay
    ON dbo.TblBranchExceptionalHours (BranchID, BusinessDate)
    WHERE IsActive = 1;

-- Establish and prove the stronger active-row rule before retiring the legacy
-- inactive-row cap; this changes no business data or historical rows.
DECLARE @tableId int = OBJECT_ID(N'dbo.TblBranchExceptionalHours');
DECLARE @activeIndex int = (
 SELECT index_id FROM sys.indexes WHERE object_id=@tableId
 AND name=N'UX_TblBranchExHours_ActiveDay' AND is_unique=1 AND has_filter=1
 AND is_disabled=0 AND is_hypothetical=0
 AND UPPER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(filter_definition,N'[',N''),N']',N''),N'(',N''),N')',N''),N' ',N''))=N'ISACTIVE=1'
);
IF @activeIndex IS NULL
 OR (SELECT COUNT(*) FROM sys.index_columns WHERE object_id=@tableId AND index_id=@activeIndex AND key_ordinal>0)<>2
 OR NOT EXISTS (SELECT 1 FROM sys.index_columns WHERE object_id=@tableId AND index_id=@activeIndex AND key_ordinal=1 AND column_id=COLUMNPROPERTY(@tableId,N'BranchID','ColumnId'))
 OR NOT EXISTS (SELECT 1 FROM sys.index_columns WHERE object_id=@tableId AND index_id=@activeIndex AND key_ordinal=2 AND column_id=COLUMNPROPERTY(@tableId,N'BusinessDate','ColumnId'))
 THROW 51005, 'Unexpected branch-hours active index; manual schema review required', 1;

DECLARE @oldIndex int = (SELECT unique_index_id FROM sys.key_constraints
 WHERE parent_object_id=@tableId AND name=N'UQ_TblBranchExHours' AND type=N'UQ');
IF @oldIndex IS NOT NULL
BEGIN
 IF (SELECT COUNT(*) FROM sys.index_columns WHERE object_id=@tableId AND index_id=@oldIndex AND key_ordinal>0)<>3
 OR NOT EXISTS (SELECT 1 FROM sys.index_columns WHERE object_id=@tableId AND index_id=@oldIndex AND key_ordinal=1 AND column_id=COLUMNPROPERTY(@tableId,N'BranchID','ColumnId'))
 OR NOT EXISTS (SELECT 1 FROM sys.index_columns WHERE object_id=@tableId AND index_id=@oldIndex AND key_ordinal=2 AND column_id=COLUMNPROPERTY(@tableId,N'BusinessDate','ColumnId'))
 OR NOT EXISTS (SELECT 1 FROM sys.index_columns WHERE object_id=@tableId AND index_id=@oldIndex AND key_ordinal=3 AND column_id=COLUMNPROPERTY(@tableId,N'IsActive','ColumnId'))
  THROW 51006, 'Unexpected legacy branch-hours constraint; manual schema review required', 1;
 ALTER TABLE dbo.TblBranchExceptionalHours DROP CONSTRAINT UQ_TblBranchExHours;
END;
COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
