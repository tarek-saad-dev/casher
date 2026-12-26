import path from 'path';
import { checksumFile } from '../checksum';
import { executeSqlFile } from '../sqlBatch';
import type { DrvoMigrationDefinition } from '../types';

const schema = path.join(__dirname, '..', '..', '..', 'db', 'drvo-migrations', '055-service-catalog-controls', 'schema.sql');

export const serviceCatalogControlsMigration: DrvoMigrationDefinition = {
  migrationId: 55,
  migrationKey: 'service-catalog-controls',
  name: 'Non-destructive service category visibility and service ordering',
  dependencies: ['master-data-tenancy'],
  checksum: checksumFile(schema),
  control: {
    kind: 'schema',
    risk: 'MEDIUM',
    requiresBackup: true,
    lockProfile: 'potentially-blocking',
    rollbackStrategy: 'Revert the application deployment; leave both additive columns and existing settings intact. No automatic down-migration.',
  },
  async apply(ctx) {
    await executeSqlFile(ctx.pool, schema);
  },
  async verify(ctx) {
    const result = await ctx.pool.request().query(`
      SELECT c.name FROM sys.columns c
      JOIN sys.default_constraints d ON d.object_id = c.default_object_id
      WHERE c.is_nullable = 0 AND (
        (c.object_id = OBJECT_ID(N'dbo.TblCat') AND c.name = N'IsActive'
          AND c.system_type_id = TYPE_ID(N'bit')
          AND REPLACE(REPLACE(REPLACE(d.definition,N'(',N''),N')',N''),N' ',N'') = N'1') OR
        (c.object_id = OBJECT_ID(N'dbo.TblPro') AND c.name = N'SortOrder'
          AND c.system_type_id = TYPE_ID(N'int')
          AND REPLACE(REPLACE(REPLACE(d.definition,N'(',N''),N')',N''),N' ',N'') = N'0')
      );
    `);
    const names = new Set(result.recordset.map((row: { name: string }) => row.name));
    const missing = ['IsActive', 'SortOrder'].filter((name) => !names.has(name));
    return { ok: !missing.length, failures: missing.map((name) => `Invalid or missing service catalog column: ${name}`) };
  },
};
