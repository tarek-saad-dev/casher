import 'server-only';
import { sql } from '@/lib/db';
import type mssql from 'mssql';

export type CategoryReference = { table: string; column: string; count: number };

/**
 * Every row anywhere in the database that points at this category: services/products
 * (TblPro, deleted ones included), plus every foreign key that references dbo.TblCat
 * (e.g. legacy employee links). Read-only.
 */
export async function findCategoryReferences(
  request: () => mssql.Request,
  categoryId: number,
  tenantId: string,
): Promise<CategoryReference[]> {
  const refs: CategoryReference[] = [];

  const pro = await request()
    .input('CatID', sql.Int, categoryId)
    .input('tenantId', sql.UniqueIdentifier, tenantId)
    .query<{ n: number }>(`SELECT COUNT(*) AS n FROM [dbo].[TblPro] WHERE CatID = @CatID AND TenantId = @tenantId`);
  if (pro.recordset[0].n > 0) refs.push({ table: 'TblPro', column: 'CatID', count: pro.recordset[0].n });

  const fks = await request().query<{ tableName: string; columnName: string }>(`
    SELECT DISTINCT
      QUOTENAME(OBJECT_SCHEMA_NAME(fk.parent_object_id)) + '.' + QUOTENAME(OBJECT_NAME(fk.parent_object_id)) AS tableName,
      QUOTENAME(pc.name) AS columnName
    FROM sys.foreign_keys fk
    JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
    JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
    WHERE fk.referenced_object_id = OBJECT_ID(N'dbo.TblCat')
      AND fk.parent_object_id <> OBJECT_ID(N'dbo.TblPro')
  `);
  for (const fk of fks.recordset) {
    // Names come from sys catalog views and are QUOTENAME-escaped; the value is parameterised.
    const r = await request()
      .input('CatID', sql.Int, categoryId)
      .query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${fk.tableName} WHERE ${fk.columnName} = @CatID`);
    if (r.recordset[0].n > 0) {
      refs.push({ table: fk.tableName.replace(/[[\]]/g, '').replace(/^dbo\./, ''), column: fk.columnName.replace(/[[\]]/g, ''), count: r.recordset[0].n });
    }
  }
  return refs;
}

const TABLE_LABELS: Record<string, string> = {
  TblPro: 'خدمة أو منتج',
  TblEmp: 'موظف',
};

export function categoryInUseMessage(refs: CategoryReference[]): string {
  const total = refs.reduce((sum, r) => sum + r.count, 0);
  const parts = refs.map(r => `${r.count} ${TABLE_LABELS[r.table] ?? `سجل في ${r.table}`}`);
  return `التصنيف ده مربوط بـ ${total} عنصر (${parts.join('، ')}). انقلهم لتصنيف تاني الأول، وبعدين امسحه.`;
}
