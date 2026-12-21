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
  '031-agent-tool-actor',
  'schema.sql',
);

/**
 * Who asked, on the agent tool audit row.
 *
 * The read bridge lets Instinct call the same read tools the in-POS assistant calls. Without a
 * caller column those rows would look like staff calls, so this adds two nullable/defaulted columns
 * to the audit table: `Actor` ('staff' or 'instinct', default 'staff') and `ActorRef` (the service
 * token label). Additive only: no existing column changes, existing rows keep their meaning, and the
 * SQL sink writes the columns only when it finds them, so deploy order does not matter.
 */
export const agentToolActorMigration: DrvoMigrationDefinition = {
  migrationId: 31,
  migrationKey: 'agent-tool-actor',
  name: 'Agent tool audit caller columns',
  dependencies: ['agent-tool-storage'],
  checksum: checksumFile(SCHEMA),
  control: {
    kind: 'schema',
    risk: 'LOW',
    requiresBackup: false,
    lockProfile: 'short',
    rollbackStrategy:
      'Drop the two columns: ALTER TABLE dbo.TblAgentToolAudit DROP CONSTRAINT DF_TblAgentToolAudit_Actor, COLUMN Actor, COLUMN ActorRef. No other object references them, and the application falls back to the base insert when they are absent.',
  },
  async apply(ctx) {
    await executeSqlFile(ctx.pool, SCHEMA);
  },
  async verify(ctx) {
    const result = await ctx.pool.request().query(
      "SELECT CASE WHEN COL_LENGTH('dbo.TblAgentToolAudit','Actor') IS NOT NULL AND COL_LENGTH('dbo.TblAgentToolAudit','ActorRef') IS NOT NULL THEN 1 ELSE 0 END ok",
    );
    const ok = Number(result.recordset[0]?.ok) === 1;
    return { ok, failures: ok ? [] : ['Missing TblAgentToolAudit.Actor / ActorRef'] };
  },
};
