-- CUT STORE salon link (owner 2026-12-29: "اعمل كل الافكار اللي قلنا عليها"): the store and the salon
-- feed each other. Additive only and re-runnable: four new tables, no change to any existing table,
-- column or row. Recording a product here never moves stock: a product used during a service is not
-- a sale, so TblBranchInventory and TblInventoryMovement stay exactly as the POS leaves them.
SET NOCOUNT ON;
GO
-- Products the barber used on the customer during a paid visit (sales invoice), shown to the
-- customer in CUT CLUB under «آخر زيارة» with a buy button.
IF OBJECT_ID(N'dbo.TblCommerceVisitProduct',N'U') IS NULL
CREATE TABLE dbo.TblCommerceVisitProduct(
 VisitProductID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceVisitProduct PRIMARY KEY,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 SaleInvID INT NOT NULL,
 ClientID INT NULL,
 BranchID INT NULL,
 EmpID INT NULL,
 ProID INT NOT NULL CONSTRAINT FK_TblCommerceVisitProduct_Pro REFERENCES dbo.TblPro(ProID),
 SortOrder INT NOT NULL CONSTRAINT DF_TblCommerceVisitProduct_Sort DEFAULT(0),
 CreatedBy INT NULL,
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceVisitProduct_Created DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT UQ_TblCommerceVisitProduct_Line UNIQUE(TenantId,SaleInvID,ProID)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceVisitProduct') AND name=N'IX_TblCommerceVisitProduct_Client')
 CREATE INDEX IX_TblCommerceVisitProduct_Client ON dbo.TblCommerceVisitProduct(TenantId,ClientID,SaleInvID) WHERE ClientID IS NOT NULL;
GO
-- The barber's one-line advice for that visit («نصيحة حلاقك»).
IF OBJECT_ID(N'dbo.TblCommerceVisitTip',N'U') IS NULL
CREATE TABLE dbo.TblCommerceVisitTip(
 TenantId UNIQUEIDENTIFIER NOT NULL,
 SaleInvID INT NOT NULL,
 TipAr NVARCHAR(400) NOT NULL,
 EmpID INT NULL,
 CreatedBy INT NULL,
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceVisitTip_Created DEFAULT(SYSUTCDATETIME()),
 UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceVisitTip_Updated DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT PK_TblCommerceVisitTip PRIMARY KEY(TenantId,SaleInvID)
);
GO
-- Store products a barber recommends («ترشيحات الحلاقين»).
IF OBJECT_ID(N'dbo.TblCommerceBarberPick',N'U') IS NULL
CREATE TABLE dbo.TblCommerceBarberPick(
 BarberPickID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceBarberPick PRIMARY KEY,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 EmpID INT NOT NULL,
 CommerceProductID INT NOT NULL CONSTRAINT FK_TblCommerceBarberPick_Product REFERENCES dbo.TblCommerceProduct(CommerceProductID),
 NoteAr NVARCHAR(300) NULL,
 SortOrder INT NOT NULL CONSTRAINT DF_TblCommerceBarberPick_Sort DEFAULT(0),
 IsActive BIT NOT NULL CONSTRAINT DF_TblCommerceBarberPick_Active DEFAULT(1),
 CreatedBy INT NULL,
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceBarberPick_Created DEFAULT(SYSUTCDATETIME()),
 UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceBarberPick_Updated DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT UQ_TblCommerceBarberPick UNIQUE(TenantId,EmpID,CommerceProductID)
);
GO
-- «جرّبه في زيارتك الجاية»: a member asks to try a product at the next visit; the POS marks it tried.
IF OBJECT_ID(N'dbo.TblCommerceTrialRequest',N'U') IS NULL
CREATE TABLE dbo.TblCommerceTrialRequest(
 TrialRequestID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceTrialRequest PRIMARY KEY,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 ClientID INT NOT NULL,
 CommerceProductID INT NOT NULL CONSTRAINT FK_TblCommerceTrialRequest_Product REFERENCES dbo.TblCommerceProduct(CommerceProductID),
 Status NVARCHAR(20) NOT NULL CONSTRAINT DF_TblCommerceTrialRequest_Status DEFAULT(N'REQUESTED'),
 BranchID INT NULL,
 SaleInvID INT NULL,
 TriedBy INT NULL,
 TriedAt DATETIME2(0) NULL,
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceTrialRequest_Created DEFAULT(SYSUTCDATETIME()),
 UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceTrialRequest_Updated DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT CK_TblCommerceTrialRequest_Status CHECK(Status IN (N'REQUESTED',N'TRIED',N'CANCELLED'))
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceTrialRequest') AND name=N'UX_TblCommerceTrialRequest_Open')
 CREATE UNIQUE INDEX UX_TblCommerceTrialRequest_Open ON dbo.TblCommerceTrialRequest(TenantId,ClientID,CommerceProductID) WHERE Status=N'REQUESTED';
GO
