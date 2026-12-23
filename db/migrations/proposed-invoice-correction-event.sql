-- Proposed additive migration; run only through reviewed deployment.
IF OBJECT_ID(N'dbo.TblInvoiceCorrectionEvent',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblInvoiceCorrectionEvent (
    CorrectionEventId uniqueidentifier NOT NULL CONSTRAINT PK_TblInvoiceCorrectionEvent PRIMARY KEY,
    TenantId uniqueidentifier NOT NULL,
    BranchId int NOT NULL,
    InvoiceId int NOT NULL,
    InvoiceType nvarchar(20) NOT NULL,
    OriginalBusinessDayId int NOT NULL,
    OriginalShiftId int NOT NULL,
    ActorUserId int NOT NULL,
    ActorDisplayName nvarchar(160) NULL,
    OccurredAt datetime2(3) NOT NULL CONSTRAINT DF_InvoiceCorrectionOccurred DEFAULT SYSUTCDATETIME(),
    Disposition nvarchar(20) NOT NULL,
    ReasonCode nvarchar(40) NOT NULL,
    Reason nvarchar(500) NOT NULL,
    BeforeTotal decimal(18,2) NOT NULL,
    AfterTotal decimal(18,2) NULL,
    OriginalCashTotal decimal(18,2) NOT NULL,
    ResultCashTotal decimal(18,2) NOT NULL,
    ReversalVerified bit NOT NULL,
    OldData nvarchar(max) NOT NULL,
    NewData nvarchar(max) NULL,
    ReplacementInvoiceId int NULL,
    ReplacementInvoiceType nvarchar(20) NULL,
    ReplacementBranchId int NULL,
    SourceAuditId bigint NOT NULL,
    CONSTRAINT CK_InvoiceCorrectionEvent_Type CHECK(InvoiceType=N'مبيعات'),
    CONSTRAINT CK_InvoiceCorrectionEvent_Disposition CHECK(Disposition IN(N'edit',N'cancel',N'refund')),
    CONSTRAINT CK_InvoiceCorrectionEvent_Link CHECK(ReplacementInvoiceId IS NULL AND ReplacementInvoiceType IS NULL AND ReplacementBranchId IS NULL),
    CONSTRAINT UQ_InvoiceCorrectionEvent_Audit UNIQUE(SourceAuditId)
  );
  CREATE INDEX IX_InvoiceCorrectionEvent_Scope ON dbo.TblInvoiceCorrectionEvent(TenantId,BranchId,OccurredAt,CorrectionEventId);
END;
GO
CREATE OR ALTER TRIGGER dbo.TR_TblInvoiceCorrectionEvent_Immutable ON dbo.TblInvoiceCorrectionEvent
INSTEAD OF UPDATE,DELETE AS
BEGIN
  THROW 51000,N'Invoice correction events are append-only',1;
END;
GO
