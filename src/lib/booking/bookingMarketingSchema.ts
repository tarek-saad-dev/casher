import type { ConnectionPool } from 'mssql';

/** One read-only schema contract shared by runtime, migration and disposable SQL proof. */
export async function isBookingMarketingSchemaReady(pool: ConnectionPool): Promise<boolean> {
  const result = await pool.request().query(`
    SELECT CASE WHEN EXISTS (
      SELECT 1 FROM sys.columns c
      INNER JOIN sys.types t ON t.user_type_id = c.user_type_id
      WHERE c.object_id = OBJECT_ID(N'dbo.Bookings', N'U')
        AND c.name = N'MarketingAttributionJson'
        AND t.name = N'nvarchar' AND c.max_length = 2048
        AND c.is_nullable = 1 AND c.is_computed = 0
    ) THEN 1 ELSE 0 END AS ok
  `);
  return Number(result.recordset[0]?.ok) === 1;
}
