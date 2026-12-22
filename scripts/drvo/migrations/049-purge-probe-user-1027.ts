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
  '049-purge-probe-user-1027',
  'schema.sql',
);

/**
 * Remove the throwaway staff login the 2026-12-22 user-tools proof created on production.
 *
 * The proof needed a real account to add, edit, delete and restore, so it made UserID 1027
 * (`instinct.probe.210533`, level user) and soft-deleted it at the end. A soft delete is the app's
 * own rule and leaves the row and the membership in place, which is right for an employee and wrong
 * for a probe: it should leave nothing behind.
 *
 * The body is guarded by that login name and by the deleted flag, so it cannot touch a different
 * account that happens to hold the id, and a second apply does nothing.
 */
export const purgeProbeUserMigration: DrvoMigrationDefinition = {
  migrationId: 49,
  migrationKey: 'purge-probe-user-1027',
  name: 'Remove the user-tools proof account (UserID 1027)',
  dependencies: ['agent-tool-actor'],
  checksum: checksumFile(SCHEMA),
  control: {
    kind: 'data',
    risk: 'MEDIUM',
    requiresBackup: true,
    lockProfile: 'short',
    rollbackStrategy:
      'The row is a probe with no sales, bookings or ledger rows against it. If it is ever wanted back, the users screen recreates it in one call; nothing references UserID 1027.',
  },
  async apply(ctx) {
    await executeSqlFile(ctx.pool, SCHEMA);
  },
  async verify(ctx) {
    const result = await ctx.pool.request().query(
      "SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM dbo.TblUser WHERE UserID = 1027) AND NOT EXISTS (SELECT 1 FROM dbo.TenantMembership WHERE TenantId = '413D433E-F36B-1410-8820-009EC495C7E1' AND LegacyUserId = 1027) THEN 1 ELSE 0 END ok",
    );
    const ok = Number(result.recordset[0]?.ok) === 1;
    return { ok, failures: ok ? [] : ['UserID 1027 or its membership is still present'] };
  },
};
