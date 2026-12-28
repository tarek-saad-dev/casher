import type { ConnectionPool } from 'mssql';

let columnReady: boolean | null = null;

async function tblProHasSortOrder(db: ConnectionPool): Promise<boolean> {
  const result = await db.request().query(`
    SELECT COUNT(*) AS cnt
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = 'dbo'
      AND TABLE_NAME = 'TblPro'
      AND COLUMN_NAME = 'SortOrder'
  `);
  return (result.recordset[0]?.cnt ?? 0) > 0;
}

/**
 * Idempotent — adds TblPro.SortOrder so services can be ordered inside their category.
 * Lower SortOrder = shown first. Existing rows are seeded once by ProID so the
 * catalogue keeps its current order until someone reorders it.
 */
export async function ensureTblProSortOrderColumn(db: ConnectionPool): Promise<boolean> {
  if (columnReady === true) return true;
  if (columnReady === false) return false;

  try {
    await db.request().query(`
      IF COL_LENGTH(N'dbo.TblPro', N'SortOrder') IS NULL
      BEGIN
        ALTER TABLE dbo.TblPro
        ADD SortOrder INT NOT NULL
          CONSTRAINT DF_TblPro_SortOrder DEFAULT (0);
      END;
    `);
  } catch (err) {
    console.warn('[ensureTblProSortOrderColumn] ALTER TABLE failed:', err);
  }

  try {
    columnReady = await tblProHasSortOrder(db);
    if (!columnReady) {
      console.warn('[ensureTblProSortOrderColumn] SortOrder still missing');
      return false;
    }

    await db.request().query(`
      ;WITH ranked AS (
        SELECT ProID,
          ROW_NUMBER() OVER (PARTITION BY CatID ORDER BY ProID) * 10 AS rn
        FROM dbo.TblPro
        WHERE SortOrder = 0
      )
      UPDATE p
      SET SortOrder = ranked.rn
      FROM dbo.TblPro p
      INNER JOIN ranked ON ranked.ProID = p.ProID;
    `);

    return true;
  } catch (err) {
    console.warn('[ensureTblProSortOrderColumn] column check/backfill failed:', err);
    columnReady = false;
    return false;
  }
}

export function tblProSortOrderSelect(hasColumn: boolean, alias = 'p'): string {
  return hasColumn
    ? `ISNULL(${alias}.SortOrder, 0) AS ProSortOrder`
    : 'CAST(0 AS INT) AS ProSortOrder';
}
