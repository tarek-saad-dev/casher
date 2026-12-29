-- CUT PASS inside CUT CLUB (owner 2026-12-29: "ضيفهم انهم يبقو جزء من cut club بيتم شراءهم وعرضهم وكل حاجه في cut club").
-- A member picks a card in CUT CLUB and pays for it at the branch; the POS sees the request on the customer and
-- the request closes on the sale invoice that issues the card. Additive only and re-runnable: one new table,
-- no change to any existing table, column or row. No money moves here.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.TblClientPassRequest',N'U') IS NULL
CREATE TABLE dbo.TblClientPassRequest(
 PassRequestID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblClientPassRequest PRIMARY KEY,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 ClientID INT NOT NULL,
 PassProductID INT NOT NULL CONSTRAINT FK_TblClientPassRequest_Product REFERENCES dbo.TblPassProduct(PassProductID),
 Status NVARCHAR(20) NOT NULL CONSTRAINT DF_TblClientPassRequest_Status DEFAULT(N'REQUESTED'),
 ClientPassID INT NULL,
 SaleInvID INT NULL,
 SaleBranchID INT NULL,
 CancelledBy NVARCHAR(20) NULL,
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblClientPassRequest_Created DEFAULT(SYSUTCDATETIME()),
 UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblClientPassRequest_Updated DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT CK_TblClientPassRequest_Status CHECK(Status IN (N'REQUESTED',N'FULFILLED',N'CANCELLED')),
 CONSTRAINT CK_TblClientPassRequest_Fulfilled CHECK(Status<>N'FULFILLED' OR SaleInvID IS NOT NULL)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPassRequest') AND name=N'UX_TblClientPassRequest_Open')
 CREATE UNIQUE INDEX UX_TblClientPassRequest_Open ON dbo.TblClientPassRequest(TenantId,ClientID,PassProductID) WHERE Status=N'REQUESTED';
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPassRequest') AND name=N'IX_TblClientPassRequest_Client')
 CREATE INDEX IX_TblClientPassRequest_Client ON dbo.TblClientPassRequest(TenantId,ClientID,Status);
GO
