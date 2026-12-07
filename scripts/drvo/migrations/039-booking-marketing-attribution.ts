import path from 'path';
import { checksumFile } from '../checksum';
import { executeSqlFile } from '../sqlBatch';
import type { DrvoMigrationDefinition } from '../types';
import { isBookingMarketingSchemaReady } from '../../../src/lib/booking/bookingMarketingSchema';

const SCHEMA = path.join(__dirname, '..', '..', '..', 'db', 'drvo-migrations', '039-booking-marketing-attribution', 'schema.sql');

/** Isolated registered candidate; migration execution requires separate approval. */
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
    const ok = await isBookingMarketingSchemaReady(ctx.pool);
    return { ok, failures: ok ? [] : ['Missing or incompatible nullable Bookings.MarketingAttributionJson'] };
  },
};
