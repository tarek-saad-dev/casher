import type { ConnectionPool } from 'mssql';

let columnReady: boolean | null = null;

async function tblCatHasIsActive(db: ConnectionPool): Promise<boolean> {
  const result = await db.request().query(`
    SELECT COUNT(*) AS cnt
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = 'dbo'
      AND TABLE_NAME = 'TblCat'
      AND COLUMN_NAME = 'IsActive'
  `);
  return (result.recordset[0]?.cnt ?? 0) > 0;
}

/**
 * Idempotent — adds TblCat.IsActive (BIT, default 1) so a category can be hidden
 * from the public catalog without deleting it or its linked rows.
 */
export async function ensureTblCatIsActiveColumn(db: ConnectionPool): Promise<boolean> {
  if (columnReady === true) return true;
  if (columnReady === false) return false;

  try {
    await db.request().query(`
      IF COL_LENGTH(N'dbo.TblCat', N'IsActive') IS NULL
      BEGIN
        ALTER TABLE dbo.TblCat
        ADD IsActive BIT NOT NULL
          CONSTRAINT DF_TblCat_IsActive DEFAULT (1);
      END;
    `);
  } catch (err) {
    console.warn('[ensureTblCatIsActiveColumn] ALTER TABLE failed:', err);
  }

  try {
    columnReady = await tblCatHasIsActive(db);
    if (!columnReady) {
      console.warn('[ensureTblCatIsActiveColumn] IsActive still missing');
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[ensureTblCatIsActiveColumn] column check failed:', err);
    columnReady = false;
    return false;
  }
}

export function tblCatIsActiveSelect(hasColumn: boolean, alias = 'c'): string {
  return hasColumn
    ? `CAST(ISNULL(${alias}.IsActive, 1) AS BIT) AS IsActive`
    : 'CAST(1 AS BIT) AS IsActive';
}

export function tblCatActiveWhere(hasColumn: boolean, alias = 'c'): string {
  return hasColumn ? `AND ISNULL(${alias}.IsActive, 1) = 1` : '';
}
