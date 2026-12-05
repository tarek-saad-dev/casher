/** Shared read-only aggregate statement for authenticated API and staging SQL proof. */
export const BOOKING_GROWTH_SQL = `
        WITH Scoped AS (
          SELECT
            CASE WHEN LOWER(LTRIM(RTRIM(b.Source))) IN (N'online',N'website',N'whatsapp',N'phone',N'walk_in',N'admin',N'operations')
              THEN LOWER(LTRIM(RTRIM(b.Source))) ELSE N'other' END AS source,
            CASE WHEN LOWER(LTRIM(RTRIM(b.Status))) IN (N'confirmed',N'pending',N'arrived',N'queued',N'in_service',N'in_progress',N'rescheduled',N'cancelled',N'canceled',N'completed',N'done',N'no_show',N'noshow',N'expired')
              THEN LOWER(LTRIM(RTRIM(b.Status))) ELSE N'unknown' END AS status,
            CASE WHEN b.ConvertedInvID > 0 AND NULLIF(LTRIM(RTRIM(b.ConvertedInvType)),N'') IS NOT NULL THEN 1 ELSE 0 END AS linked
          FROM dbo.Bookings b
          WHERE b.BranchID = @branch AND b.BookingDate >= @from AND b.BookingDate < @end
            AND EXISTS (SELECT 1 FROM dbo.Location l WHERE l.TenantId = @tenant AND l.LegacyBranchId = b.BranchID)
        )
        SELECT source, status, COUNT_BIG(*) AS count, SUM(CONVERT(bigint,linked)) AS linked
        FROM Scoped GROUP BY source, status;
      `;
