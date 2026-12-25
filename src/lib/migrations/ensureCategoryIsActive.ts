import type { ConnectionPool } from 'mssql';

/** Read-only capability check. Only the central DRVO migration can add the column. */
export async function ensureTblCatIsActiveColumn(db: ConnectionPool): Promise<boolean> {
  const result = await db.request().query(`
    SELECT CASE WHEN COL_LENGTH(N'dbo.TblCat', N'IsActive') IS NULL THEN 0 ELSE 1 END AS Ready;
  `);
  return Number(result.recordset[0]?.Ready) === 1;
}

export function tblCatIsActiveSelect(hasColumn: boolean, alias = 'c'): string {
  return hasColumn
    ? `CAST(ISNULL(${alias}.IsActive, 1) AS BIT) AS IsActive`
    : 'CAST(1 AS BIT) AS IsActive';
}

export function tblCatActiveWhere(hasColumn: boolean, alias = 'c'): string {
  return hasColumn ? `AND ISNULL(${alias}.IsActive, 1) = 1` : '';
}
