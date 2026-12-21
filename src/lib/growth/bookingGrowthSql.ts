/** Legacy Bookings have only BranchID. A branch mapped to multiple tenants has
 * no unambiguous owner. Fail closed, including historical/suspended mappings.
 * Keep a second ownership predicate inside the aggregate for concurrent drift. */
export const GROWTH_SCOPE_GUARD_SQL = `
IF EXISTS (SELECT 1 FROM dbo.Location WHERE TenantId=@tenant AND LegacyBranchId=@branch)
   AND EXISTS (SELECT 1 FROM dbo.Location WHERE TenantId<>@tenant AND LegacyBranchId=@branch)
  THROW 51039, 'Ambiguous growth branch ownership', 1;
IF NOT EXISTS (SELECT 1 FROM dbo.Location WHERE TenantId=@tenant AND LegacyBranchId=@branch AND Status=N'active')
  THROW 51040, 'Growth branch ownership unavailable', 1;
`;
export const GROWTH_EXCLUSIVE_OWNER_SQL = `
NOT EXISTS (SELECT 1 FROM dbo.Location other
 WHERE other.LegacyBranchId=b.BranchID AND other.TenantId<>@tenant)
`;

/** Shared read-only aggregate statement for authenticated API and staging SQL proof. */
export const BOOKING_GROWTH_SQL = `
        ${GROWTH_SCOPE_GUARD_SQL}
        WITH Scoped AS (
          SELECT
            CASE WHEN LOWER(LTRIM(RTRIM(b.Source))) IN (N'online',N'website',N'whatsapp',N'phone',N'walk_in',N'admin',N'operations')
              THEN LOWER(LTRIM(RTRIM(b.Source))) ELSE N'other' END AS source,
            CASE WHEN LOWER(LTRIM(RTRIM(b.Status))) IN (N'confirmed',N'pending',N'arrived',N'queued',N'in_service',N'in_progress',N'rescheduled',N'cancelled',N'canceled',N'completed',N'done',N'no_show',N'noshow',N'expired')
              THEN LOWER(LTRIM(RTRIM(b.Status))) ELSE N'unknown' END AS status,
            CASE WHEN b.ConvertedInvID > 0 AND NULLIF(LTRIM(RTRIM(b.ConvertedInvType)),N'') IS NOT NULL THEN 1 ELSE 0 END AS linked
          FROM dbo.Bookings b
          WHERE b.BranchID = @branch AND b.BookingDate >= @from AND b.BookingDate < @end
            AND EXISTS (SELECT 1 FROM dbo.Location l WHERE l.TenantId = @tenant AND l.LegacyBranchId = b.BranchID AND l.Status = N'active')
            AND ${GROWTH_EXCLUSIVE_OWNER_SQL}
        )
        SELECT source, status, COUNT_BIG(*) AS count, SUM(CONVERT(bigint,linked)) AS linked
        FROM Scoped GROUP BY source, status;
      `;
