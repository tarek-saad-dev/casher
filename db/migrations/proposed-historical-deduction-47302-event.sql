-- PROPOSED ONLY: not registered in migration manifest. Do not deploy or apply
-- without separate explicit authorization for the historical operation.
SET NOCOUNT ON;
IF OBJECT_ID(N'dbo.HistoricalDeduction47302CorrectionEvent',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.HistoricalDeduction47302CorrectionEvent (
    EventID int IDENTITY(1,1) NOT NULL PRIMARY KEY,
    TenantId uniqueidentifier NOT NULL,
    BranchID int NOT NULL,
    EmployeeID int NOT NULL,
    SourceCashMoveID int NOT NULL,
    SourceDocumentID int NOT NULL,
    OffsetCashMoveID int NOT NULL,
    OffsetDocumentID int NOT NULL,
    DeductionLedgerID int NOT NULL,
    AdvanceLedgerID int NOT NULL,
    ReplacementLedgerID int NOT NULL,
    RequestKey uniqueidentifier NOT NULL,
    ActorID int NOT NULL,
    Reason nvarchar(300) NOT NULL,
    PreviewFingerprint char(64) NOT NULL,
    PartnerReviewFingerprint char(64) NOT NULL,
    CashFingerprint char(64) NOT NULL,
    SourceEditHistoryHash char(64) NOT NULL,
    SourceEditActorID int NOT NULL,
    SourceEditAt nvarchar(50) NOT NULL,
    BeforeBalanceCents bigint NOT NULL,
    AfterBalanceCents bigint NOT NULL,
    ApprovalExpiresAt datetime2(3) NOT NULL,
    CreatedAt datetime2(3) NOT NULL DEFAULT(SYSUTCDATETIME()),
    CONSTRAINT UQ_HistoricalDeduction47302_Source UNIQUE(SourceCashMoveID),
    CONSTRAINT UQ_HistoricalDeduction47302_Request UNIQUE(TenantId,RequestKey),
    CONSTRAINT CK_HistoricalDeduction47302_ExactSource CHECK(SourceCashMoveID=47302 AND SourceDocumentID=511546 AND OffsetCashMoveID=47303 AND OffsetDocumentID=2708194),
    CONSTRAINT CK_HistoricalDeduction47302_ApprovalWindow CHECK(CreatedAt<=ApprovalExpiresAt),
    CONSTRAINT CK_HistoricalDeduction47302_Balance CHECK(AfterBalanceCents-BeforeBalanceCents=2000),
    CONSTRAINT CK_HistoricalDeduction47302_LedgerIds CHECK(DeductionLedgerID<>AdvanceLedgerID AND DeductionLedgerID<>ReplacementLedgerID AND AdvanceLedgerID<>ReplacementLedgerID),
    CONSTRAINT FK_HistoricalDeduction47302_Source FOREIGN KEY(SourceCashMoveID) REFERENCES dbo.TblCashMove(ID),
    CONSTRAINT FK_HistoricalDeduction47302_Offset FOREIGN KEY(OffsetCashMoveID) REFERENCES dbo.TblCashMove(ID),
    CONSTRAINT FK_HistoricalDeduction47302_Deduction FOREIGN KEY(DeductionLedgerID) REFERENCES dbo.TblEmpLedgerEntry(ID),
    CONSTRAINT FK_HistoricalDeduction47302_Advance FOREIGN KEY(AdvanceLedgerID) REFERENCES dbo.TblEmpLedgerEntry(ID),
    CONSTRAINT FK_HistoricalDeduction47302_Replacement FOREIGN KEY(ReplacementLedgerID) REFERENCES dbo.TblEmpLedgerEntry(ID)
  );
END;
GO
CREATE OR ALTER TRIGGER dbo.TR_HistoricalDeduction47302_Immutable
ON dbo.HistoricalDeduction47302CorrectionEvent
AFTER UPDATE, DELETE AS
BEGIN
  SET NOCOUNT ON;
  THROW 51083, 'Historical deduction correction event is immutable', 1;
END;
GO
