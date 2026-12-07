-- Additive, nullable, no backfill. No changes to existing booking records.
IF OBJECT_ID(N'dbo.Bookings', N'U') IS NULL
  THROW 51000, 'Bookings table missing; attribution migration refused', 1;

-- SET is scoped to the dynamic batch. Static SQL only, no user input.
IF COL_LENGTH(N'dbo.Bookings', N'MarketingAttributionJson') IS NULL
  EXEC sys.sp_executesql N'
    SET LOCK_TIMEOUT 5000;
    ALTER TABLE dbo.Bookings ADD MarketingAttributionJson NVARCHAR(1024) NULL;
  ';
