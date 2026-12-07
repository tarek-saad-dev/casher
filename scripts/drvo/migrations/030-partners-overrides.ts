import path from 'path';
import { checksumFile } from '../checksum';
import { executeSqlFile } from '../sqlBatch';
import type { DrvoMigrationDefinition } from '../types';

const schema = path.join(__dirname, '../../../db/drvo-migrations/030-partners-overrides/schema.sql');
export const partnersOverridesMigration: DrvoMigrationDefinition = {
  migrationId: 30, migrationKey: 'partners-financial-overrides', name: 'Partner financial override SQL state and audit',
  dependencies: ['master-data-tenancy'], checksum: checksumFile(schema),
  control: { kind: 'schema', risk: 'MEDIUM', requiresBackup: true, lockProfile: 'short',
    rollbackStrategy: 'Retain tables and audit; before activation only, keep verified external state. After cutover never roll back to file-only readers without a reviewed export and frozen writes.' },
  async apply(ctx) { await executeSqlFile(ctx.pool, schema); },
  async verify(ctx) {
    const r = await ctx.pool.request().query(`
      SELECT CASE WHEN OBJECT_ID(N'dbo.PartnerOverrideMonth',N'U') IS NOT NULL
        AND OBJECT_ID(N'dbo.PartnerOverrideAudit',N'U') IS NOT NULL
        AND OBJECT_ID(N'dbo.PartnerOverrideCutover',N'U') IS NOT NULL
        AND (SELECT COUNT(*) FROM sys.triggers WHERE name IN ('TR_PartnerOverrideAudit_Immutable','TR_PartnerOverrideMonth_NoDelete','TR_PartnerOverrideCutover_Immutable') AND is_disabled=0)=3
        THEN 1 ELSE 0 END AS ok`);
    const ok = Number(r.recordset[0]?.ok) === 1;
    return { ok, failures: ok ? [] : ['Missing partner override tables or protection triggers'] };
  }
};
