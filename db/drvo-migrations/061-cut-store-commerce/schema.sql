-- CUT STORE commerce foundation (owner plan 2026-12-28): an online shop for hair and beard products
-- on cutsaloon.com/store, sharing the cashier's catalog and per-branch stock.
-- Additive only and re-runnable: eight new tables, no change to any existing table, column or row.
-- The sellable unit (SKU) stays dbo.TblPro (one row per product size, with its own barcode and price),
-- and stock stays dbo.TblBranchInventory + dbo.TblInventoryMovement. The new tables add only what a
-- shop needs on top: a store listing grouping sizes, media, non-sellable stock buckets, reservations,
-- orders, order lines and order history. Nothing reads or writes them until CUT_STORE_ENABLED is on.
SET NOCOUNT ON;
GO
-- One store page per product; its sizes are variants pointing at TblPro rows.
IF OBJECT_ID(N'dbo.TblCommerceProduct',N'U') IS NULL
CREATE TABLE dbo.TblCommerceProduct(
 CommerceProductID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceProduct PRIMARY KEY,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 Slug NVARCHAR(120) NOT NULL,
 TitleAr NVARCHAR(200) NOT NULL,
 TitleEn NVARCHAR(200) NULL,
 SubtitleAr NVARCHAR(300) NULL,
 SubtitleEn NVARCHAR(300) NULL,
 DescriptionAr NVARCHAR(MAX) NULL,
 DescriptionEn NVARCHAR(MAX) NULL,
 HowToUseAr NVARCHAR(MAX) NULL,
 HowToUseEn NVARCHAR(MAX) NULL,
 Brand NVARCHAR(100) NULL,
 CategoryKey NVARCHAR(40) NOT NULL CONSTRAINT DF_TblCommerceProduct_Category DEFAULT(N'styling'),
 HoldLevel TINYINT NULL,
 ShineLevel TINYINT NULL,
 WashEase TINYINT NULL,
 FinishKey NVARCHAR(30) NULL,
 HairTypes NVARCHAR(200) NULL,
 SuitsAr NVARCHAR(400) NULL,
 NotForAr NVARCHAR(400) NULL,
 Status NVARCHAR(20) NOT NULL CONSTRAINT DF_TblCommerceProduct_Status DEFAULT(N'DRAFT'),
 SortOrder INT NOT NULL CONSTRAINT DF_TblCommerceProduct_Sort DEFAULT(0),
 CreatedBy INT NULL,
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceProduct_Created DEFAULT(SYSUTCDATETIME()),
 UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceProduct_Updated DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT UQ_TblCommerceProduct_Slug UNIQUE(TenantId,Slug),
 CONSTRAINT CK_TblCommerceProduct_Status CHECK(Status IN (N'DRAFT',N'PUBLISHED',N'HIDDEN',N'ARCHIVED')),
 CONSTRAINT CK_TblCommerceProduct_Levels CHECK((HoldLevel IS NULL OR HoldLevel BETWEEN 0 AND 5)
  AND (ShineLevel IS NULL OR ShineLevel BETWEEN 0 AND 5) AND (WashEase IS NULL OR WashEase BETWEEN 0 AND 5))
);
GO
IF OBJECT_ID(N'dbo.TblCommerceVariant',N'U') IS NULL
CREATE TABLE dbo.TblCommerceVariant(
 CommerceVariantID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceVariant PRIMARY KEY,
 CommerceProductID INT NOT NULL CONSTRAINT FK_TblCommerceVariant_Product REFERENCES dbo.TblCommerceProduct(CommerceProductID),
 ProID INT NOT NULL CONSTRAINT FK_TblCommerceVariant_Pro REFERENCES dbo.TblPro(ProID),
 SizeLabelAr NVARCHAR(60) NULL,
 SizeLabelEn NVARCHAR(60) NULL,
 SizeMl DECIMAL(10,2) NULL,
 CompareAtPrice DECIMAL(10,2) NULL,
 IsDefault BIT NOT NULL CONSTRAINT DF_TblCommerceVariant_Default DEFAULT(0),
 IsSellableOnline BIT NOT NULL CONSTRAINT DF_TblCommerceVariant_Online DEFAULT(1),
 MaxPerOrder INT NOT NULL CONSTRAINT DF_TblCommerceVariant_Max DEFAULT(5),
 SortOrder INT NOT NULL CONSTRAINT DF_TblCommerceVariant_Sort DEFAULT(0),
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceVariant_Created DEFAULT(SYSUTCDATETIME()),
 UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceVariant_Updated DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT UQ_TblCommerceVariant_Pro UNIQUE(ProID),
 CONSTRAINT CK_TblCommerceVariant_Max CHECK(MaxPerOrder BETWEEN 1 AND 50),
 CONSTRAINT CK_TblCommerceVariant_Compare CHECK(CompareAtPrice IS NULL OR CompareAtPrice>0)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceVariant') AND name=N'IX_TblCommerceVariant_Product')
 CREATE INDEX IX_TblCommerceVariant_Product ON dbo.TblCommerceVariant(CommerceProductID,SortOrder) INCLUDE(ProID,IsDefault,IsSellableOnline);
GO
IF OBJECT_ID(N'dbo.TblCommerceProductMedia',N'U') IS NULL
CREATE TABLE dbo.TblCommerceProductMedia(
 MediaID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceProductMedia PRIMARY KEY,
 CommerceProductID INT NOT NULL CONSTRAINT FK_TblCommerceProductMedia_Product REFERENCES dbo.TblCommerceProduct(CommerceProductID),
 Kind NVARCHAR(20) NOT NULL CONSTRAINT DF_TblCommerceProductMedia_Kind DEFAULT(N'IMAGE'),
 Url NVARCHAR(1000) NOT NULL,
 AltAr NVARCHAR(200) NULL,
 AltEn NVARCHAR(200) NULL,
 SortOrder INT NOT NULL CONSTRAINT DF_TblCommerceProductMedia_Sort DEFAULT(0),
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceProductMedia_Created DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT CK_TblCommerceProductMedia_Kind CHECK(Kind IN (N'IMAGE',N'VIDEO'))
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceProductMedia') AND name=N'IX_TblCommerceProductMedia_Product')
 CREATE INDEX IX_TblCommerceProductMedia_Product ON dbo.TblCommerceProductMedia(CommerceProductID,SortOrder);
GO
-- Units that sit on the shelf but must never be sold: testers, salon use, damaged, expired, returns
-- under inspection. Available = QtyOnHand - these - active reservations.
IF OBJECT_ID(N'dbo.TblCommerceStockHold',N'U') IS NULL
CREATE TABLE dbo.TblCommerceStockHold(
 StockHoldID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceStockHold PRIMARY KEY,
 BranchID INT NOT NULL CONSTRAINT FK_TblCommerceStockHold_Branch REFERENCES dbo.TblBranch(BranchID),
 ProID INT NOT NULL CONSTRAINT FK_TblCommerceStockHold_Pro REFERENCES dbo.TblPro(ProID),
 Bucket NVARCHAR(20) NOT NULL,
 Qty DECIMAL(10,2) NOT NULL CONSTRAINT DF_TblCommerceStockHold_Qty DEFAULT(0),
 UpdatedBy INT NULL,
 UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceStockHold_Updated DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT UQ_TblCommerceStockHold UNIQUE(BranchID,ProID,Bucket),
 CONSTRAINT CK_TblCommerceStockHold_Bucket CHECK(Bucket IN (N'TESTER',N'INTERNAL_USE',N'DAMAGED',N'EXPIRED',N'QUARANTINE')),
 CONSTRAINT CK_TblCommerceStockHold_Qty CHECK(Qty>=0)
);
GO
IF OBJECT_ID(N'dbo.TblCommerceOrder',N'U') IS NULL
CREATE TABLE dbo.TblCommerceOrder(
 CommerceOrderID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceOrder PRIMARY KEY,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 OrderNumber NVARCHAR(30) NOT NULL,
 PublicToken CHAR(43) NOT NULL,
 Channel NVARCHAR(20) NOT NULL CONSTRAINT DF_TblCommerceOrder_Channel DEFAULT(N'WEB'),
 Status NVARCHAR(30) NOT NULL CONSTRAINT DF_TblCommerceOrder_Status DEFAULT(N'PLACED'),
 ClientID INT NULL,
 CustomerName NVARCHAR(120) NOT NULL,
 CustomerPhone NVARCHAR(20) NOT NULL,
 FulfillmentType NVARCHAR(30) NOT NULL,
 FulfillmentBranchID INT NULL CONSTRAINT FK_TblCommerceOrder_Branch REFERENCES dbo.TblBranch(BranchID),
 BookingID INT NULL,
 AddressCity NVARCHAR(80) NULL,
 AddressArea NVARCHAR(120) NULL,
 AddressLine NVARCHAR(400) NULL,
 AddressNotes NVARCHAR(400) NULL,
 PaymentMethod NVARCHAR(30) NOT NULL,
 PaymentStatus NVARCHAR(30) NOT NULL CONSTRAINT DF_TblCommerceOrder_PayStatus DEFAULT(N'UNPAID'),
 Currency CHAR(3) NOT NULL CONSTRAINT DF_TblCommerceOrder_Currency DEFAULT('EGP'),
 Subtotal DECIMAL(12,2) NOT NULL,
 DiscountTotal DECIMAL(12,2) NOT NULL CONSTRAINT DF_TblCommerceOrder_Discount DEFAULT(0),
 ShippingFee DECIMAL(12,2) NOT NULL CONSTRAINT DF_TblCommerceOrder_Shipping DEFAULT(0),
 GrandTotal DECIMAL(12,2) NOT NULL,
 CustomerNote NVARCHAR(500) NULL,
 IdempotencyKey NVARCHAR(80) NOT NULL,
 ReservedUntil DATETIME2(0) NULL,
 SaleInvID INT NULL,
 SaleInvType NVARCHAR(20) NULL,
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceOrder_Created DEFAULT(SYSUTCDATETIME()),
 UpdatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceOrder_Updated DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT UQ_TblCommerceOrder_Number UNIQUE(TenantId,OrderNumber),
 CONSTRAINT UQ_TblCommerceOrder_Token UNIQUE(PublicToken),
 CONSTRAINT UQ_TblCommerceOrder_Idempotency UNIQUE(TenantId,IdempotencyKey),
 CONSTRAINT CK_TblCommerceOrder_Status CHECK(Status IN (N'PENDING_PAYMENT',N'PLACED',N'CONFIRMED',N'PREPARING',
  N'READY_FOR_PICKUP',N'SHIPPED',N'OUT_FOR_DELIVERY',N'DELIVERED',N'PICKED_UP',N'DELIVERY_FAILED',N'CANCELLED',N'RETURNED')),
 CONSTRAINT CK_TblCommerceOrder_Fulfillment CHECK(FulfillmentType IN (N'DELIVERY',N'PICKUP_BRANCH',N'PICKUP_WITH_BOOKING')),
 CONSTRAINT CK_TblCommerceOrder_Pickup CHECK(FulfillmentType=N'DELIVERY' OR FulfillmentBranchID IS NOT NULL),
 CONSTRAINT CK_TblCommerceOrder_Payment CHECK(PaymentMethod IN (N'CASH_ON_DELIVERY',N'PAY_AT_BRANCH',N'CARD',N'WALLET')),
 CONSTRAINT CK_TblCommerceOrder_PayStatus CHECK(PaymentStatus IN (N'UNPAID',N'AUTHORIZED',N'PAID',N'PARTIALLY_REFUNDED',N'REFUNDED',N'FAILED')),
 CONSTRAINT CK_TblCommerceOrder_Money CHECK(Subtotal>=0 AND DiscountTotal>=0 AND ShippingFee>=0 AND GrandTotal>=0
  AND GrandTotal=Subtotal-DiscountTotal+ShippingFee)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceOrder') AND name=N'IX_TblCommerceOrder_Status')
 CREATE INDEX IX_TblCommerceOrder_Status ON dbo.TblCommerceOrder(TenantId,Status,CreatedAt) INCLUDE(FulfillmentType,FulfillmentBranchID,GrandTotal);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceOrder') AND name=N'IX_TblCommerceOrder_Phone')
 CREATE INDEX IX_TblCommerceOrder_Phone ON dbo.TblCommerceOrder(TenantId,CustomerPhone,CreatedAt);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceOrder') AND name=N'IX_TblCommerceOrder_Client')
 CREATE INDEX IX_TblCommerceOrder_Client ON dbo.TblCommerceOrder(ClientID,CreatedAt) WHERE ClientID IS NOT NULL;
GO
IF OBJECT_ID(N'dbo.TblCommerceOrderLine',N'U') IS NULL
CREATE TABLE dbo.TblCommerceOrderLine(
 CommerceOrderLineID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceOrderLine PRIMARY KEY,
 CommerceOrderID INT NOT NULL CONSTRAINT FK_TblCommerceOrderLine_Order REFERENCES dbo.TblCommerceOrder(CommerceOrderID),
 CommerceVariantID INT NOT NULL CONSTRAINT FK_TblCommerceOrderLine_Variant REFERENCES dbo.TblCommerceVariant(CommerceVariantID),
 ProID INT NOT NULL CONSTRAINT FK_TblCommerceOrderLine_Pro REFERENCES dbo.TblPro(ProID),
 NameAr NVARCHAR(250) NOT NULL,
 Qty INT NOT NULL,
 UnitPrice DECIMAL(12,2) NOT NULL,
 DiscountValue DECIMAL(12,2) NOT NULL CONSTRAINT DF_TblCommerceOrderLine_Discount DEFAULT(0),
 LineTotal DECIMAL(12,2) NOT NULL,
 UnitCost DECIMAL(12,2) NULL,
 CONSTRAINT UQ_TblCommerceOrderLine_Variant UNIQUE(CommerceOrderID,CommerceVariantID),
 CONSTRAINT CK_TblCommerceOrderLine_Qty CHECK(Qty BETWEEN 1 AND 50),
 CONSTRAINT CK_TblCommerceOrderLine_Money CHECK(UnitPrice>=0 AND DiscountValue>=0 AND LineTotal=UnitPrice*Qty-DiscountValue AND LineTotal>=0)
);
GO
-- Stock promised to an order and not yet handed over. One row per order line and branch.
IF OBJECT_ID(N'dbo.TblCommerceReservation',N'U') IS NULL
CREATE TABLE dbo.TblCommerceReservation(
 ReservationID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceReservation PRIMARY KEY,
 CommerceOrderID INT NOT NULL CONSTRAINT FK_TblCommerceReservation_Order REFERENCES dbo.TblCommerceOrder(CommerceOrderID),
 CommerceOrderLineID INT NOT NULL CONSTRAINT FK_TblCommerceReservation_Line REFERENCES dbo.TblCommerceOrderLine(CommerceOrderLineID),
 BranchID INT NOT NULL CONSTRAINT FK_TblCommerceReservation_Branch REFERENCES dbo.TblBranch(BranchID),
 ProID INT NOT NULL CONSTRAINT FK_TblCommerceReservation_Pro REFERENCES dbo.TblPro(ProID),
 Qty DECIMAL(10,2) NOT NULL,
 Status NVARCHAR(20) NOT NULL CONSTRAINT DF_TblCommerceReservation_Status DEFAULT(N'ACTIVE'),
 ExpiresAt DATETIME2(0) NULL,
 MovementID BIGINT NULL,
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceReservation_Created DEFAULT(SYSUTCDATETIME()),
 ClosedAt DATETIME2(0) NULL,
 CONSTRAINT CK_TblCommerceReservation_Status CHECK(Status IN (N'ACTIVE',N'CONSUMED',N'RELEASED',N'EXPIRED')),
 CONSTRAINT CK_TblCommerceReservation_Qty CHECK(Qty>0)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceReservation') AND name=N'IX_TblCommerceReservation_Active')
 CREATE INDEX IX_TblCommerceReservation_Active ON dbo.TblCommerceReservation(BranchID,ProID) INCLUDE(Qty,ExpiresAt) WHERE Status=N'ACTIVE';
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceReservation') AND name=N'IX_TblCommerceReservation_Order')
 CREATE INDEX IX_TblCommerceReservation_Order ON dbo.TblCommerceReservation(CommerceOrderID,Status);
GO
IF OBJECT_ID(N'dbo.TblCommerceOrderEvent',N'U') IS NULL
CREATE TABLE dbo.TblCommerceOrderEvent(
 OrderEventID BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_TblCommerceOrderEvent PRIMARY KEY,
 CommerceOrderID INT NOT NULL CONSTRAINT FK_TblCommerceOrderEvent_Order REFERENCES dbo.TblCommerceOrder(CommerceOrderID),
 FromStatus NVARCHAR(30) NULL,
 ToStatus NVARCHAR(30) NOT NULL,
 ActorType NVARCHAR(20) NOT NULL,
 UserID INT NULL,
 Note NVARCHAR(500) NULL,
 CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_TblCommerceOrderEvent_Created DEFAULT(SYSUTCDATETIME()),
 CONSTRAINT CK_TblCommerceOrderEvent_Actor CHECK(ActorType IN (N'CUSTOMER',N'STAFF',N'SYSTEM'))
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.TblCommerceOrderEvent') AND name=N'IX_TblCommerceOrderEvent_Order')
 CREATE INDEX IX_TblCommerceOrderEvent_Order ON dbo.TblCommerceOrderEvent(CommerceOrderID,CreatedAt);
GO
