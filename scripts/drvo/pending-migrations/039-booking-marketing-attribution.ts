import path from 'path';
import { checksumFile } from '../checksum';
import { executeSqlFile } from '../sqlBatch';
import type { DrvoMigrationDefinition } from '../types';

const SCHEMA = path.join(__dirname, '..', '..', '..', 'db', 'pending-drvo-migrations', '039-booking-marketing-attribution', 'schema.sql');

/** Proposed reservation only. Do not register until immutable manifest 030–038 is reconciled. */
export const bookingMarketingAttributionMigration: DrvoMigrationDefinition = {
  migrationId: 39,
  migrationKey: 'booking-marketing-attribution',
  name: 'Optional bounded marketing attribution on existing booking record',
  dependencies: ['booking-prerequisites'],
  checksum: checksumFile(SCHEMA),
  control: {
    kind: 'schema', risk: 'MEDIUM', requiresBackup: true, lockProfile: 'short',
    rollbackStrategy: 'Disable BOOKING_MARKETING_ATTRIBUTION_ENABLED and roll back application usage. Retain the nullable column and all recorded data; no destructive down migration.',
  },
  async apply(ctx) { await executeSqlFile(ctx.pool, SCHEMA); },
  async verify(ctx) {
    const r = await ctx.pool.request().query(`
      SELECT CASE WHEN EXISTS (
          SELECT 1 FROM sys.columns c
          INNER JOIN sys.types t ON t.user_type_id = c.user_type_id
          WHERE c.object_id = OBJECT_ID(N'dbo.Bookings', N'U')
            AND c.name = N'MarketingAttributionJson'
            AND t.name = N'nvarchar' AND c.max_length = 2048
            AND c.is_nullable = 1 AND c.is_computed = 0
        ) THEN 1 ELSE 0 END AS ok
    `);
    const ok = Number(r.recordset[0]?.ok) === 1;
    return { ok, failures: ok ? [] : ['Missing or incompatible nullable Bookings.MarketingAttributionJson'] };
  },
};
