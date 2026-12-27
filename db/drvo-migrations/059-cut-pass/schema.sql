-- CUT PASS: a prepaid card of visits (for example 4 hair and beard plus 4 hot towels as a gift).
-- Additive only; re-runnable. Nothing reads or writes these tables until CUT_PASS_ENABLED is switched on.
-- No existing table, customer, invoice, balance or tier is changed.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.TblPassProduct',N'U') IS NULL
CREATE TABLE dbo.TblPassProduct(
 PassProductID INT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 NameAr NVARCHAR(80) NOT NULL,
 NameEn NVARCHAR(80) NULL,
 SaleProID INT NOT NULL,
 ValidityDays SMALLINT NOT NULL,
 BranchID INT NULL,
 Status NVARCHAR(10) NOT NULL CONSTRAINT DF_TblPassProduct_Status DEFAULT(N'PAUSED'),
 NotesAr NVARCHAR(300) NULL,
 CreatedByUserID INT NULL,
 CreatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_TblPassProduct_Created DEFAULT SYSUTCDATETIME(),
 UpdatedByUserID INT NULL,
 UpdatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_TblPassProduct_Updated DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_TblPassProduct PRIMARY KEY CLUSTERED(PassProductID),
 CONSTRAINT CK_TblPassProduct_Status CHECK(Status IN(N'ACTIVE',N'PAUSED',N'ARCHIVED')),
 CONSTRAINT CK_TblPassProduct_Validity CHECK(ValidityDays BETWEEN 1 AND 730)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblPassProduct') AND name=N'UX_TblPassProduct_SalePro')
 CREATE UNIQUE INDEX UX_TblPassProduct_SalePro ON dbo.TblPassProduct(TenantId,SaleProID) WHERE Status<>N'ARCHIVED';
GO
IF OBJECT_ID(N'dbo.TblPassProductItem',N'U') IS NULL
CREATE TABLE dbo.TblPassProductItem(
 ItemID INT IDENTITY(1,1) NOT NULL,
 PassProductID INT NOT NULL,
 ProID INT NOT NULL,
 Qty TINYINT NOT NULL,
 IsBonus BIT NOT NULL CONSTRAINT DF_TblPassProductItem_Bonus DEFAULT(0),
 CONSTRAINT PK_TblPassProductItem PRIMARY KEY CLUSTERED(ItemID),
 CONSTRAINT FK_TblPassProductItem_Product FOREIGN KEY(PassProductID) REFERENCES dbo.TblPassProduct(PassProductID),
 CONSTRAINT CK_TblPassProductItem_Qty CHECK(Qty BETWEEN 1 AND 50)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblPassProductItem') AND name=N'UX_TblPassProductItem_Line')
 CREATE UNIQUE INDEX UX_TblPassProductItem_Line ON dbo.TblPassProductItem(PassProductID,ProID,IsBonus);
GO
IF OBJECT_ID(N'dbo.TblClientPass',N'U') IS NULL
CREATE TABLE dbo.TblClientPass(
 ClientPassID INT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 ClientID INT NOT NULL,
 PassProductID INT NOT NULL,
 NameAr NVARCHAR(80) NOT NULL,
 PaidAmount DECIMAL(10,2) NOT NULL,
 SaleInvID INT NOT NULL,
 SaleInvType NVARCHAR(20) NOT NULL,
 SaleLineNo SMALLINT NOT NULL,
 SaleBranchID INT NOT NULL,
 PurchasedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_TblClientPass_Purchased DEFAULT SYSUTCDATETIME(),
 ExpiresAtUtc DATETIME2(0) NOT NULL,
 Status NVARCHAR(10) NOT NULL CONSTRAINT DF_TblClientPass_Status DEFAULT(N'ACTIVE'),
 CancelledAtUtc DATETIME2(0) NULL,
 CancelReason NVARCHAR(200) NULL,
 CONSTRAINT PK_TblClientPass PRIMARY KEY CLUSTERED(ClientPassID),
 CONSTRAINT FK_TblClientPass_Product FOREIGN KEY(PassProductID) REFERENCES dbo.TblPassProduct(PassProductID),
 CONSTRAINT CK_TblClientPass_Status CHECK(Status IN(N'ACTIVE',N'USED_UP',N'EXPIRED',N'CANCELLED')),
 CONSTRAINT CK_TblClientPass_Paid CHECK(PaidAmount>=0)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPass') AND name=N'UX_TblClientPass_SaleLine')
 CREATE UNIQUE INDEX UX_TblClientPass_SaleLine ON dbo.TblClientPass(TenantId,SaleInvType,SaleInvID,SaleLineNo);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPass') AND name=N'IX_TblClientPass_Client')
 CREATE INDEX IX_TblClientPass_Client ON dbo.TblClientPass(TenantId,ClientID,Status) INCLUDE(ExpiresAtUtc,NameAr,PassProductID);
GO
IF OBJECT_ID(N'dbo.TblClientPassUnit',N'U') IS NULL
CREATE TABLE dbo.TblClientPassUnit(
 UnitID BIGINT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 ClientPassID INT NOT NULL,
 ProID INT NOT NULL,
 IsBonus BIT NOT NULL,
 UnitValue DECIMAL(10,2) NOT NULL,
 Status NVARCHAR(10) NOT NULL CONSTRAINT DF_TblClientPassUnit_Status DEFAULT(N'ACTIVE'),
 UsedInvID INT NULL,
 UsedInvType NVARCHAR(20) NULL,
 UsedDetailID INT NULL,
 UsedEmpID INT NULL,
 UsedBranchID INT NULL,
 UsedAtUtc DATETIME2(0) NULL,
 UsedBookingID INT NULL,
 CONSTRAINT PK_TblClientPassUnit PRIMARY KEY CLUSTERED(UnitID),
 CONSTRAINT FK_TblClientPassUnit_Pass FOREIGN KEY(ClientPassID) REFERENCES dbo.TblClientPass(ClientPassID),
 CONSTRAINT CK_TblClientPassUnit_Status CHECK(Status IN(N'ACTIVE',N'USED',N'EXPIRED',N'CANCELLED')),
 CONSTRAINT CK_TblClientPassUnit_Value CHECK(UnitValue>=0),
 CONSTRAINT CK_TblClientPassUnit_Used CHECK((Status=N'USED' AND UsedInvID IS NOT NULL) OR (Status<>N'USED' AND UsedInvID IS NULL))
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPassUnit') AND name=N'IX_TblClientPassUnit_Pass')
 CREATE INDEX IX_TblClientPassUnit_Pass ON dbo.TblClientPassUnit(ClientPassID,Status) INCLUDE(ProID,IsBonus,UnitValue);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPassUnit') AND name=N'IX_TblClientPassUnit_UsedInv')
 CREATE INDEX IX_TblClientPassUnit_UsedInv ON dbo.TblClientPassUnit(TenantId,UsedInvType,UsedInvID) INCLUDE(UsedDetailID,UnitValue,UsedEmpID)
  WHERE UsedInvID IS NOT NULL;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblClientPassUnit') AND name=N'UX_TblClientPassUnit_Detail')
 CREATE UNIQUE INDEX UX_TblClientPassUnit_Detail ON dbo.TblClientPassUnit(UsedDetailID) WHERE UsedDetailID IS NOT NULL;
GO
