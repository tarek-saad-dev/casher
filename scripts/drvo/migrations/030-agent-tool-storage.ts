import path from 'path';
import { checksumFile } from '../checksum';
import { executeSqlFile } from '../sqlBatch';
import type { DrvoMigrationDefinition } from '../types';

const SCHEMA = path.join(
  __dirname,
  '..',
  '..',
  '..',
  'db',
  'drvo-migrations',
  '030-agent-tool-storage',
  'schema.sql',
);

/**
 * Storage for the agent tool trail: one row per tool call, one row per escalation.
 *
 * Additive only: two new tables and their indexes, no existing table touched, no foreign key into
 * existing data, and nothing reads them until the SQL sinks ship behind the same interfaces the
 * logger sinks already implement.
 */
export const agentToolStorageMigration: DrvoMigrationDefinition = {
  migrationId: 30,
  migrationKey: 'agent-tool-storage',
  name: 'Agent tool audit and escalation storage',
  dependencies: ['platform-core'],
  checksum: checksumFile(SCHEMA),
  control: {
    kind: 'schema',
    risk: 'LOW',
    requiresBackup: false,
    lockProfile: 'short',
    rollbackStrategy:
      'Drop dbo.TblAgentToolAudit and dbo.TblBotEscalation. Both tables are new, are written only by the agent tool SQL sinks, and are referenced by no existing object, so dropping them loses no pre-existing data and needs no application rollback. Reverting the application commit first also stops the writes.',
  },
  async apply(ctx) {
    await executeSqlFile(ctx.pool, SCHEMA);
  },
  async verify(ctx) {
    const result = await ctx.pool.request().query(
      "SELECT CASE WHEN OBJECT_ID(N'dbo.TblAgentToolAudit',N'U') IS NOT NULL AND OBJECT_ID(N'dbo.TblBotEscalation',N'U') IS NOT NULL THEN 1 ELSE 0 END ok",
    );
    const ok = Number(result.recordset[0]?.ok) === 1;
    return {
      ok,
      failures: ok ? [] : ['Missing TblAgentToolAudit and/or TblBotEscalation'],
    };
  },
};
