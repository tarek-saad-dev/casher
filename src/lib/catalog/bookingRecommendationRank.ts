import type { ConnectionPool } from 'mssql';

/** Explicit administrative preference, not popularity. SQL INT is the storage bound. */
export function normalizeBookingRecommendationRank(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2147483647 ? value : undefined;
}

/** Read only. Request handlers never create or alter schema. */
export async function hasBookingRecommendationRankColumn(db: ConnectionPool): Promise<boolean> {
  const r = await db.request().query(`
    SELECT CASE WHEN EXISTS (SELECT 1 FROM sys.columns
      WHERE object_id=OBJECT_ID(N'dbo.TblPro') AND name=N'BookingRecommendationRank'
      AND system_type_id=56 AND max_length=4 AND is_nullable=1 AND is_computed=0)
      THEN 1 ELSE 0 END AS Ready
  `);
  return Number(r.recordset[0]?.Ready) === 1;
}

export function bookingRecommendationRankSelect(ready: boolean): string {
  return ready ? 'p.BookingRecommendationRank' : 'CAST(NULL AS INT) AS BookingRecommendationRank';
}
