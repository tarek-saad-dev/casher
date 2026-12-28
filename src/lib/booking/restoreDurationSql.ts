/**
 * Total duration of a restored booking's services, for its conflict check. The production database
 * runs below compatibility level 130 (no STRING_SPLIT), so the ids are written into the query as
 * validated positive integers. No valid ids means no query: the caller keeps its 30-minute default.
 */
export function restoreDurationSql(serviceIds: readonly unknown[]): string | null {
  const ids = [...new Set(serviceIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!ids.length) return null;
  return `SELECT COALESCE(SUM(DurationMinutes), 30) AS totalDuration FROM [dbo].[TblServices] WHERE ProID IN (${ids.join(',')})`;
}
