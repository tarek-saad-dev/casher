-- Booking offer events (owner request 2026-12-27): an offer can run on chosen weekdays and/or
-- between two times of day (Cairo), and a percent offer can cover every service ("half price
-- Tuesday 12 to 4"). Additive only; re-runnable. Existing offers keep their meaning: NULL days and
-- NULL times = every day, all day; their TargetProID stays as it is. Nothing reads the new columns
-- until BOOKING_OFFER_EVENTS_ENABLED is switched on. No customer, balance or tier is changed.
SET NOCOUNT ON;
GO
IF COL_LENGTH(N'dbo.BookingOffer',N'DaysMask') IS NULL
 ALTER TABLE dbo.BookingOffer ADD DaysMask TINYINT NULL;
GO
IF COL_LENGTH(N'dbo.BookingOffer',N'StartMinute') IS NULL
 ALTER TABLE dbo.BookingOffer ADD StartMinute SMALLINT NULL;
GO
IF COL_LENGTH(N'dbo.BookingOffer',N'EndMinute') IS NULL
 ALTER TABLE dbo.BookingOffer ADD EndMinute SMALLINT NULL;
GO
-- A percent event may cover every service: TargetProID NULL. The live index includes the column,
-- so it is rebuilt around the change (the table holds a handful of rows).
IF EXISTS(SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'TargetProID' AND is_nullable=0)
BEGIN
 IF EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'IX_BookingOffer_Live')
  DROP INDEX IX_BookingOffer_Live ON dbo.BookingOffer;
 ALTER TABLE dbo.BookingOffer ALTER COLUMN TargetProID INT NULL;
END
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'IX_BookingOffer_Live')
 CREATE INDEX IX_BookingOffer_Live ON dbo.BookingOffer(TenantId,Status,EndsOn)
  INCLUDE(StartsOn,Kind,TargetProID,PercentOff,FixedPrice,GiftProID,Audience,BranchID,TitleAr,TitleEn,DaysMask,StartMinute,EndMinute);
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'CK_BookingOffer_Days')
 ALTER TABLE dbo.BookingOffer WITH CHECK ADD CONSTRAINT CK_BookingOffer_Days CHECK(DaysMask IS NULL OR DaysMask BETWEEN 1 AND 127);
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'CK_BookingOffer_Window')
 ALTER TABLE dbo.BookingOffer WITH CHECK ADD CONSTRAINT CK_BookingOffer_Window CHECK(
  (StartMinute IS NULL AND EndMinute IS NULL)
  OR (StartMinute BETWEEN 0 AND 1439 AND EndMinute BETWEEN 1 AND 1440 AND StartMinute<EndMinute));
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'CK_BookingOffer_Target')
 ALTER TABLE dbo.BookingOffer WITH CHECK ADD CONSTRAINT CK_BookingOffer_Target CHECK(TargetProID IS NOT NULL OR Kind=N'PERCENT');
GO
