import type { ConnectionPool } from 'mssql';

/** Read-only metadata: never create or backfill category columns in a request. */
export async function categoryDisplayColumns(db: ConnectionPool): Promise<{names:boolean; sortOrder:boolean}> {
  const row = (await db.request().query(`
    SELECT CASE WHEN COL_LENGTH(N'dbo.TblCat', N'CatNameAr') IS NOT NULL
             AND COL_LENGTH(N'dbo.TblCat', N'CatNameEn') IS NOT NULL THEN 1 ELSE 0 END AS names,
           CASE WHEN COL_LENGTH(N'dbo.TblCat', N'SortOrder') IS NOT NULL THEN 1 ELSE 0 END AS sortOrder
  `)).recordset[0];
  return {names:Number(row?.names)===1,sortOrder:Number(row?.sortOrder)===1};
}

export function categoryDisplaySelect(names:boolean, alias='c'):string {
  return names ? `${alias}.CatNameAr, ${alias}.CatNameEn`
    : 'CAST(NULL AS NVARCHAR(200)) AS CatNameAr, CAST(NULL AS NVARCHAR(200)) AS CatNameEn';
}
