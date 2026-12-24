-- PROPOSED only. Do not apply until reviewed. This is separate from current-day invoice edit/cancel.
IF OBJECT_ID(N'dbo.TblHistoricalInvoiceTypeCorrection',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblHistoricalInvoiceTypeCorrection(
    RequestId uniqueidentifier NOT NULL CONSTRAINT PK_HistoricalInvoiceTypeCorrection PRIMARY KEY,
    TenantId uniqueidentifier NOT NULL,
    BranchId int NOT NULL,
    InvoiceType nvarchar(20) NOT NULL,
    InvoiceId int NOT NULL,
    DetailId int NOT NULL,
    ProductId int NOT NULL,
    PriorType nvarchar(50) NULL,
    CorrectedType nvarchar(20) NOT NULL,
    BeforeFingerprint char(64) NOT NULL,
    AfterFingerprint char(64) NOT NULL,
    Authority nvarchar(100) NOT NULL,
    ActorUserId int NOT NULL,
    OccurredAt datetime2(3) NOT NULL CONSTRAINT DF_HistoricalInvoiceTypeTime DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_HistoricalInvoiceTypeTarget CHECK(InvoiceType IN(N'مبيعات',N'مبيعات بالكارت') AND InvoiceId=12128 AND DetailId=39331 AND ProductId=1057 AND CorrectedType=N'serv'),
    CONSTRAINT UQ_HistoricalInvoiceTypeIdentity UNIQUE(TenantId,BranchId,InvoiceType,InvoiceId,DetailId)
  );
END;
GO
CREATE OR ALTER TRIGGER dbo.TR_HistoricalInvoiceTypeCorrection_Immutable ON dbo.TblHistoricalInvoiceTypeCorrection
INSTEAD OF UPDATE,DELETE AS
BEGIN
  THROW 51000,N'Historical invoice type correction evidence is append-only',1;
END;
GO
