-- Booking offers: monthly offers and gifts shown in online booking and applied at the cashier.
-- Additive only; re-runnable. Nothing reads these tables until BOOKING_OFFERS_ENABLED is switched on.
-- No existing table, customer, balance or tier is changed.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.BookingOffer',N'U') IS NULL
CREATE TABLE dbo.BookingOffer(
 OfferID INT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 TitleAr NVARCHAR(80) NOT NULL,
 TitleEn NVARCHAR(80) NULL,
 Kind NVARCHAR(16) NOT NULL,
 TargetProID INT NOT NULL,
 PercentOff TINYINT NULL,
 FixedPrice DECIMAL(10,2) NULL,
 GiftProID INT NULL,
 Audience NVARCHAR(12) NOT NULL CONSTRAINT DF_BookingOffer_Audience DEFAULT(N'ALL'),
 BranchID INT NULL,
 StartsOn DATE NOT NULL,
 EndsOn DATE NOT NULL,
 Status NVARCHAR(10) NOT NULL CONSTRAINT DF_BookingOffer_Status DEFAULT(N'DRAFT'),
 CreatedByUserID INT NULL,
 CreatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_BookingOffer_Created DEFAULT SYSUTCDATETIME(),
 UpdatedByUserID INT NULL,
 UpdatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_BookingOffer_Updated DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_BookingOffer PRIMARY KEY CLUSTERED(OfferID),
 CONSTRAINT CK_BookingOffer_Kind CHECK(Kind IN(N'PERCENT',N'FIXED_PRICE',N'GIFT')),
 CONSTRAINT CK_BookingOffer_Audience CHECK(Audience IN(N'ALL',N'CUT_CLUB')),
 CONSTRAINT CK_BookingOffer_Status CHECK(Status IN(N'DRAFT',N'ACTIVE',N'PAUSED',N'ENDED')),
 CONSTRAINT CK_BookingOffer_Dates CHECK(StartsOn<=EndsOn),
 CONSTRAINT CK_BookingOffer_Shape CHECK(
   (Kind=N'PERCENT' AND PercentOff BETWEEN 1 AND 100 AND FixedPrice IS NULL AND GiftProID IS NULL)
   OR (Kind=N'FIXED_PRICE' AND FixedPrice>=0 AND PercentOff IS NULL AND GiftProID IS NULL)
   OR (Kind=N'GIFT' AND GiftProID IS NOT NULL AND PercentOff IS NULL AND FixedPrice IS NULL))
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'IX_BookingOffer_Live')
 CREATE INDEX IX_BookingOffer_Live ON dbo.BookingOffer(TenantId,Status,EndsOn)
  INCLUDE(StartsOn,Kind,TargetProID,PercentOff,FixedPrice,GiftProID,Audience,BranchID,TitleAr,TitleEn);
GO
IF OBJECT_ID(N'dbo.BookingOfferRedemption',N'U') IS NULL
CREATE TABLE dbo.BookingOfferRedemption(
 RedemptionID BIGINT IDENTITY(1,1) NOT NULL,
 TenantId UNIQUEIDENTIFIER NOT NULL,
 OfferID INT NOT NULL,
 BookingID INT NULL,
 ClientID INT NULL,
 InvID INT NULL,
 DiscountAmount DECIMAL(10,2) NOT NULL CONSTRAINT DF_BookingOfferRedemption_Amount DEFAULT(0),
 GiftProID INT NULL,
 Status NVARCHAR(10) NOT NULL CONSTRAINT DF_BookingOfferRedemption_Status DEFAULT(N'APPLIED'),
 CreatedByUserID INT NULL,
 CreatedAtUtc DATETIME2(0) NOT NULL CONSTRAINT DF_BookingOfferRedemption_Created DEFAULT SYSUTCDATETIME(),
 CONSTRAINT PK_BookingOfferRedemption PRIMARY KEY CLUSTERED(RedemptionID),
 CONSTRAINT FK_BookingOfferRedemption_Offer FOREIGN KEY(OfferID) REFERENCES dbo.BookingOffer(OfferID),
 CONSTRAINT CK_BookingOfferRedemption_Status CHECK(Status IN(N'APPLIED',N'VOIDED')),
 CONSTRAINT CK_BookingOfferRedemption_Amount CHECK(DiscountAmount>=0)
);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.BookingOfferRedemption') AND name=N'UX_BookingOfferRedemption_Booking')
 CREATE UNIQUE INDEX UX_BookingOfferRedemption_Booking ON dbo.BookingOfferRedemption(TenantId,OfferID,BookingID)
  WHERE BookingID IS NOT NULL;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.BookingOfferRedemption') AND name=N'IX_BookingOfferRedemption_Offer')
 CREATE INDEX IX_BookingOfferRedemption_Offer ON dbo.BookingOfferRedemption(TenantId,OfferID,Status) INCLUDE(DiscountAmount,CreatedAtUtc);
GO
