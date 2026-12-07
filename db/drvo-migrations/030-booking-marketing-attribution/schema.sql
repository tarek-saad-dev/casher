-- Additive, nullable, no backfill. No changes to existing booking records.
IF OBJECT_ID(N'dbo.Bookings', N'U') IS NULL
  THROW 51000, 'Bookings table missing; attribution migration refused', 1;
IF COL_LENGTH(N'dbo.Bookings', N'MarketingAttributionJson') IS NULL
BEGIN
  DECLARE @previousLockTimeout INT = @@LOCK_TIMEOUT;
  BEGIN TRY
    SET LOCK_TIMEOUT 5000;
    ALTER TABLE dbo.Bookings ADD MarketingAttributionJson NVARCHAR(1024) NULL;
    SET LOCK_TIMEOUT @previousLockTimeout;
  END TRY
  BEGIN CATCH
    SET LOCK_TIMEOUT @previousLockTimeout;
    THROW;
  END CATCH;
END;
