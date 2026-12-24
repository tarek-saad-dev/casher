-- Proposed additive migration; apply after invoice correction event schema.
IF OBJECT_ID(N'dbo.TblInvoiceCorrectionEvent',N'U') IS NULL THROW 51000,N'Invoice correction event schema required',1;
IF OBJECT_ID(N'dbo.TblInvoiceCorrectionReplacement',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblInvoiceCorrectionReplacement(
    CorrectionEventId uniqueidentifier NOT NULL CONSTRAINT PK_InvoiceCorrectionReplacement PRIMARY KEY,
    TenantId uniqueidentifier NOT NULL,
    BranchId int NOT NULL,
    NewInvoiceId int NOT NULL,
    NewInvoiceType nvarchar(20) NOT NULL,
    ActorUserId int NOT NULL,
    LinkedAt datetime2(3) NOT NULL CONSTRAINT DF_InvoiceReplacementLinkedAt DEFAULT SYSUTCDATETIME(),
    ReconciledCashTotal decimal(18,2) NOT NULL,
    EvidenceJson nvarchar(max) NOT NULL,
    CONSTRAINT CK_InvoiceReplacementType CHECK(NewInvoiceType=N'مبيعات'),
    CONSTRAINT FK_InvoiceReplacementEvent FOREIGN KEY(CorrectionEventId) REFERENCES dbo.TblInvoiceCorrectionEvent(CorrectionEventId),
    CONSTRAINT UQ_InvoiceReplacementNew UNIQUE(TenantId,BranchId,NewInvoiceId,NewInvoiceType)
  );
END;
GO
CREATE OR ALTER TRIGGER dbo.TR_InvoiceCorrectionReplacement_Immutable ON dbo.TblInvoiceCorrectionReplacement
INSTEAD OF UPDATE,DELETE AS
BEGIN
  THROW 51000,N'Invoice replacement links are append-only',1;
END;
GO
