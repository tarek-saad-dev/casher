-- One record of every change made from the appointments screen. Additive only.
-- Each row points at the row it wrote (RefTable/RefID) so it can be undone.
IF OBJECT_ID(N'dbo.TblAppointmentChangeLog', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblAppointmentChangeLog (
    ChangeID BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblAppointmentChangeLog PRIMARY KEY,
    BranchID INT NOT NULL,
    EmpID INT NULL,
    BusinessDate DATE NOT NULL,
    CommandKind VARCHAR(32) NOT NULL,
    CommandJson NVARCHAR(MAX) NOT NULL,
    BeforeJson NVARCHAR(MAX) NULL,
    AfterJson NVARCHAR(MAX) NULL,
    AffectedCount INT NOT NULL CONSTRAINT DF_TblApptChangeLog_Affected DEFAULT (0),
    RefTable VARCHAR(64) NOT NULL,
    RefID BIGINT NOT NULL,
    CreatedByUserID INT NULL,
    CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_TblApptChangeLog_Created DEFAULT (SYSUTCDATETIME()),
    UndoneAt DATETIME2 NULL,
    UndoneByUserID INT NULL,
    CONSTRAINT FK_TblApptChangeLog_Branch FOREIGN KEY (BranchID) REFERENCES dbo.TblBranch(BranchID),
    CONSTRAINT CK_TblApptChangeLog_Json CHECK (ISJSON(CommandJson) = 1)
  );
END;

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE object_id = OBJECT_ID(N'dbo.TblAppointmentChangeLog') AND name = N'IX_TblApptChangeLog_BranchDate'
)
  CREATE INDEX IX_TblApptChangeLog_BranchDate
    ON dbo.TblAppointmentChangeLog (BranchID, BusinessDate, ChangeID DESC);
