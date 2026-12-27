-- Branch hours for one date (closed day, late open, early close). Additive only.
-- One active row per branch and date; cancelled rows are kept for the record.
-- Filtered indexes require deterministic SET settings, including in sqlcmd and migration runners.
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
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
