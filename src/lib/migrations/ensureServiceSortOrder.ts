import type { ConnectionPool } from 'mssql';

/** Read-only capability check. Only the central DRVO migration can add the column. */
export async function ensureTblProSortOrderColumn(db: ConnectionPool): Promise<boolean> {
  const result = await db.request().query(`
    SELECT CASE WHEN COL_LENGTH(N'dbo.TblPro', N'SortOrder') IS NULL THEN 0 ELSE 1 END AS Ready;
  `);
  return Number(result.recordset[0]?.Ready) === 1;
}

export function tblProSortOrderSelect(hasColumn: boolean, alias = 'p'): string {
  return hasColumn
    ? `ISNULL(${alias}.SortOrder, 0) AS ProSortOrder`
    : 'CAST(0 AS INT) AS ProSortOrder';
}
