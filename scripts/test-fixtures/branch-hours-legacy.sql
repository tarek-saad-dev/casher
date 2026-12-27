-- Disposable fixture matching the legacy main runtime table, including inactive-row uniqueness.
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
CREATE TABLE dbo.TblBranch (BranchID int NOT NULL PRIMARY KEY);
INSERT dbo.TblBranch VALUES (1),(2);
CREATE TABLE dbo.TblBranchExceptionalHours (
        ExceptionID BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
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
        CONSTRAINT UQ_TblBranchExHours UNIQUE (BranchID, BusinessDate, IsActive)
      );
CREATE INDEX IX_TblBranchExHours_BranchDate ON dbo.TblBranchExceptionalHours (BranchID, BusinessDate) WHERE IsActive=1;
INSERT dbo.TblBranchExceptionalHours (BranchID,BusinessDate,IsClosed,ReasonText,IsActive,CancelledAt)
VALUES (1,'20261227',1,N'First retired exception',0,SYSUTCDATETIME()),
       (1,'20261227',1,N'Current exception',1,NULL),
       (2,'20261227',1,N'Other branch exception',1,NULL);
